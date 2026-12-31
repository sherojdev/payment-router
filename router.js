async function loadPaymentPage() {
    const trustedGatewayDomains = [
        'payments.cashfree.com',
        'payments-test.cashfree.com'
    ];
    const loadingState = document.getElementById('loading-state');
    const paymentState = document.getElementById('payment-state');
    const errorState = document.getElementById('error-state');
    const errorTitle = document.getElementById('error-title');
    const errorMessage = document.getElementById('error-message');
    const qrContainer = document.getElementById('qrcode');
    const copyButton = document.getElementById('copy-upi-button');
    const downloadButton = document.getElementById('download-qr-button');
    const refreshQrButton = document.getElementById('refresh-qr-button');
    const copyConfirmation = document.getElementById('copy-confirmation');
    const manualCopyInput = document.getElementById('upi-id-copy');
    const manualCopyLabel = document.getElementById('upi-id-copy-label');

    function showError(title, message) {
        loadingState.classList.add('hidden');
        paymentState.classList.add('hidden');
        errorState.classList.remove('hidden');
        errorTitle.innerText = title;
        errorMessage.innerText = message;
    }

    function parseAmount(value) {
        const amount = Number(value);
        if (!Number.isFinite(amount) || amount <= 0) return null;
        const paise = Math.round(amount * 100);
        if (!Number.isSafeInteger(paise) || Math.abs(amount * 100 - paise) > 0.000001) return null;
        return paise / 100;
    }

    let lastAttemptTimestamp = 0;
    function addAttemptTimestampToTr(upiUrl) {
        const queryStart = upiUrl.indexOf('?');
        if (queryStart === -1) return upiUrl;

        const fragmentStart = upiUrl.indexOf('#', queryStart);
        const queryEnd = fragmentStart === -1 ? upiUrl.length : fragmentStart;
        const fields = upiUrl.slice(queryStart + 1, queryEnd).split('&');
        const trIndex = fields.findIndex(field => {
            const equalsIndex = field.indexOf('=');
            return (equalsIndex === -1 ? field : field.slice(0, equalsIndex)) === 'tr';
        });
        if (trIndex === -1) return upiUrl;

        const timestamp = Math.max(Date.now(), lastAttemptTimestamp + 1);
        lastAttemptTimestamp = timestamp;
        const field = fields[trIndex];
        const equalsIndex = field.indexOf('=');
        const key = equalsIndex === -1 ? field : field.slice(0, equalsIndex);
        const value = equalsIndex === -1 ? '' : field.slice(equalsIndex + 1);
        fields[trIndex] = `${key}=${value}-${timestamp}`;

        return upiUrl.slice(0, queryStart + 1)
            + fields.join('&')
            + (fragmentStart === -1 ? '' : upiUrl.slice(fragmentStart));
    }

    function waitForQrLibrary(script) {
        if (typeof QRCode !== 'undefined') return Promise.resolve(true);
        if (!script) return Promise.resolve(false);

        return new Promise(resolve => {
            let settled = false;
            const finish = available => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve(available);
            };
            const timeout = setTimeout(() => finish(typeof QRCode !== 'undefined'), 10000);
            script.addEventListener('load', () => finish(typeof QRCode !== 'undefined'), { once: true });
            script.addEventListener('error', () => finish(false), { once: true });
            if (typeof QRCode !== 'undefined') finish(true);
        });
    }

    async function downloadQr(orderReference) {
        const canvas = qrContainer.querySelector('canvas');
        const image = qrContainer.querySelector('img');
        let dataUrl = '';
        if (canvas && typeof canvas.toDataURL === 'function') {
            dataUrl = canvas.toDataURL('image/png');
        } else if (image && image.src.startsWith('data:image/')) {
            dataUrl = image.src;
        }
        if (!dataUrl) {
            copyConfirmation.dataset.error = 'true';
            copyConfirmation.innerText = 'The QR image is not ready to download yet.';
            return;
        }

        const filename = `AutoKart-order-${orderReference}-upi-qr.png`;
        // Mobile Safari and some Android browsers ignore `download` for data URLs.
        // Prefer the native share sheet, which lets the user save the PNG to Files/Photos.
        if (navigator.share && navigator.canShare && typeof fetch === 'function') {
            try {
                const blob = await (await fetch(dataUrl)).blob();
                const file = new File([blob], filename, { type: 'image/png' });
                if (navigator.canShare({ files: [file] })) {
                    await navigator.share({ files: [file], title: 'Payment QR code' });
                    return;
                }
            } catch (error) {
                if (error && error.name === 'AbortError') return;
                // Continue to the browser download fallback.
            }
        }

        // Opening the PNG gives mobile browsers without file sharing a reliable
        // way to save it from their image viewer.
        if (typeof window.open === 'function') {
            window.open(dataUrl, '_blank');
            return;
        }

        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
    }

    async function copyUpiId(upiId) {
        copyConfirmation.innerText = '';
        delete copyConfirmation.dataset.error;
        manualCopyInput.classList.add('hidden');
        manualCopyLabel.classList.add('hidden');

        try {
            if (!navigator.clipboard || !navigator.clipboard.writeText || !window.isSecureContext) {
                throw new Error('Clipboard access is unavailable');
            }
            await navigator.clipboard.writeText(upiId);
            copyConfirmation.innerText = 'UPI ID copied';
        } catch (error) {
            manualCopyInput.value = upiId;
            manualCopyInput.classList.remove('hidden');
            manualCopyLabel.classList.remove('hidden');
            manualCopyInput.focus();
            manualCopyInput.select();
            copyConfirmation.dataset.error = 'true';
            copyConfirmation.innerText = 'Clipboard access is unavailable. The UPI ID is selected below for manual copying.';
        }

        setTimeout(() => {
            if (!copyConfirmation.dataset.error) copyConfirmation.innerText = '';
        }, 2400);
    }

    const rawSearch = window.location.search.slice(1);
    const paymentLinkIndex = rawSearch.indexOf('paymentLink=');
    let paymentLink = null;
    if (paymentLinkIndex !== -1) {
        const rawPaymentLink = rawSearch.slice(paymentLinkIndex + 'paymentLink='.length);
        if (/^[a-z][a-z0-9+.-]*%3a/i.test(rawPaymentLink)) {
            try {
                paymentLink = decodeURIComponent(rawPaymentLink);
            } catch (error) {
                paymentLink = rawPaymentLink;
            }
        } else {
            paymentLink = rawPaymentLink;
        }
    }

    if (!paymentLink) {
        showError('Payment link is missing', 'This link does not include a paymentLink value. Please reopen checkout from your AutoKart order.');
        return;
    }

    if (!/^upi:\/\/pay\?/i.test(paymentLink)) {
        let parsedPaymentLink;
        try {
            parsedPaymentLink = new URL(paymentLink);
        } catch (error) {
            showError('Payment link could not be read', 'This payment link is invalid. Please reopen checkout from your AutoKart order.');
            return;
        }
        if (parsedPaymentLink.protocol !== 'https:' || !trustedGatewayDomains.includes(parsedPaymentLink.hostname.toLowerCase())) {
            showError('Payment provider unavailable', 'This payment provider is not authorised for checkout. Please contact AutoKart support.');
            return;
        }
        window.location.href = paymentLink;
        return;
    }

    const queryStart = paymentLink.indexOf('?');
    const upiParams = new URLSearchParams(paymentLink.slice(queryStart + 1));
    const upiId = (upiParams.get('pa') || '').trim();
    const accountHolderName = (upiParams.get('pn') || '').trim();
    const amount = parseAmount(upiParams.get('am') || '');
    const currency = (upiParams.get('cu') || 'INR').toUpperCase();
    const transactionReference = (upiParams.get('tr') || '').trim();
    const transactionNote = (upiParams.get('tn') || '').trim();

    if (!/^[A-Za-z0-9._+-]{2,128}@[A-Za-z0-9.-]{2,64}$/.test(upiId)) {
        showError('UPI ID is invalid', 'The payment link does not contain a valid UPI ID. Please reopen checkout from your AutoKart order.');
        return;
    }
    if (!accountHolderName) {
        showError('Account holder name is missing', 'The payment link does not include an account holder name. Please reopen checkout from your AutoKart order.');
        return;
    }
    if (amount === null) {
        showError('Payment amount is invalid', 'The payment link does not contain a valid amount. Please reopen checkout from your AutoKart order.');
        return;
    }
    if (currency !== 'INR') {
        showError('Currency is not supported', 'This checkout page supports INR payments only.');
        return;
    }

    const amountText = new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(amount);
    const orderReference = transactionReference || transactionNote || 'Not provided';

    document.getElementById('vendor-name').innerText = 'AutoKart';
    document.getElementById('account-holder-name').innerText = accountHolderName;
    document.getElementById('amount').innerText = amountText;
    document.getElementById('upi-id-display').innerText = upiId;
    document.getElementById('order-reference').innerText = orderReference;
    document.getElementById('payment-status').dataset.status = 'pending';
    document.getElementById('payment-status-text').innerText = 'Payment status: Pending';
    manualCopyInput.value = upiId;

    const qrScript = document.getElementById('qrcode-library');
    const qrReady = await waitForQrLibrary(qrScript);
    if (!qrReady) {
        showError('QR code unavailable', 'The payment QR could not be generated. Check your connection and reload this page, or copy the UPI ID from the payment details.');
        return;
    }

    const generateFreshQr = () => {
        qrContainer.innerHTML = '';
        new QRCode(qrContainer, {
            text: addAttemptTimestampToTr(paymentLink),
            width: 240,
            height: 240,
            colorDark: '#17243a',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M
        });
    };

    generateFreshQr();
    copyButton.addEventListener('click', () => copyUpiId(upiId));
    downloadButton.addEventListener('click', () => downloadQr(transactionReference || 'payment'));
    refreshQrButton.disabled = !transactionReference;
    refreshQrButton.addEventListener('click', generateFreshQr);

    loadingState.classList.add('hidden');
    paymentState.classList.remove('hidden');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadPaymentPage, { once: true });
} else {
    loadPaymentPage();
}
