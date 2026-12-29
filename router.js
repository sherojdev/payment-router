async function routePayment() {

    // =========================================================
    // ALLOWLISTS — edit these to match your actual gateway URLs
    // Tightened to exact hostnames only (no wildcard subdomains)
    // =========================================================
    const trustedDomains = [
        'payments.cashfree.com',
        'payments-test.cashfree.com'
        // Add exact hostnames as needed: 'api.razorpay.com', 'checkout.stripe.com'
    ];

    // =========================================================
    // ROUTING ENGINE
    // =========================================================

    // Grab the raw query string so ampersands inside an unencoded payment link
    // remain part of that link. Decode only links whose scheme separator was
    // encoded by the outer URL. This preserves escapes already inside raw UPI
    // parameters, such as %20 in the payee name or transaction note.
    const rawSearch   = window.location.search.slice(1); // strip leading '?'
    const plPrefix    = 'paymentLink=';
    const plIndex     = rawSearch.indexOf(plPrefix);
    let   targetUrl   = null;

    if (plIndex !== -1) {
        const rawValue = rawSearch.slice(plIndex + plPrefix.length);
        if (/^[a-z][a-z0-9+.-]*%3a/i.test(rawValue)) {
            try {
                targetUrl = decodeURIComponent(rawValue);
            } catch (e) {
                targetUrl = rawValue;
            }
        } else {
            targetUrl = rawValue;
        }
    }

    const redirectingState = document.getElementById('redirecting-state');
    const desktopState     = document.getElementById('desktop-state');
    const mobileFallbackState = document.getElementById('mobile-fallback-state');
    const retryUpiButton   = document.getElementById('retry-upi-button');
    const errorState       = document.getElementById('error-state');
    const errorMessage     = document.getElementById('error-message');

    function showError(msg) {
        redirectingState.classList.add('hidden');
        desktopState.classList.add('hidden');
        errorState.classList.remove('hidden');
        errorMessage.innerText = msg;
    }

    let lastAttemptTimestamp = 0;
    function addAttemptTimestampToTr(upiUrl) {
        const queryStart = upiUrl.indexOf('?');
        if (queryStart === -1) return upiUrl;

        const fragmentStart = upiUrl.indexOf('#', queryStart);
        const queryEnd = fragmentStart === -1 ? upiUrl.length : fragmentStart;
        const query = upiUrl.slice(queryStart + 1, queryEnd);
        const fields = query.split('&');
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

    if (!targetUrl) {
        showError("Missing payment link parameter.");
        return;
    }

    // --- ROUTE 1: UPI NATIVE PROTOCOL ---
    // Checked BEFORE new URL() — browsers throw TypeError on non-standard schemes.
    if (/^upi:\/\//i.test(targetUrl)) {

        // Improved mobile detection: also handles iPads in desktop mode
        const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
            || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));

        // Safely extract UPI params without the URL constructor
        const queryStart = targetUrl.indexOf('?');
        const upiParams  = queryStart !== -1
            ? new URLSearchParams(targetUrl.slice(queryStart + 1))
            : new URLSearchParams();

        // pa must exist
        const payeeAddress = (upiParams.get('pa') || '').trim().toLowerCase();
        if (!payeeAddress) {
            showError("UPI recipient address is missing. Transaction blocked.");
            return;
        }

        // Amount must be a valid positive number
        const amount = parseFloat(upiParams.get('am') || '');
        if (isNaN(amount) || amount <= 0) {
            showError("Invalid payment amount in UPI link.");
            return;
        }

        // Currency must be INR if present
        const currency = (upiParams.get('cu') || 'INR').toUpperCase();
        if (currency !== 'INR') {
            showError("Only INR payments are supported.");
            return;
        }

        if (isMobile) {
            redirectingState.querySelector('h3').innerText = 'Opening your UPI app...';
            redirectingState.querySelector('p').innerText = 'If it does not open, use the button below to try again.';
            let handoffDelayElapsed = false;
            const showMobileFallback = () => {
                if (handoffDelayElapsed && document.visibilityState === 'visible') {
                    redirectingState.classList.add('hidden');
                    mobileFallbackState.classList.remove('hidden');
                }
            };
            document.addEventListener('visibilitychange', showMobileFallback);
            retryUpiButton.addEventListener('click', () => {
                window.location.href = addAttemptTimestampToTr(targetUrl);
            });
            window.location.href = addAttemptTimestampToTr(targetUrl);
            // Some browsers leave this page open when no app handles the UPI
            // scheme. Offer a user-initiated retry after the handoff attempt.
            setTimeout(() => {
                handoffDelayElapsed = true;
                showMobileFallback();
            }, 1800);
        } else {
            // Desktop: render QR code so the user can scan with their phone
            redirectingState.classList.add('hidden');
            desktopState.classList.remove('hidden');

            const qrScript = document.getElementById('qrcode-library');
            if (typeof QRCode === 'undefined' && qrScript) {
                // The QR library loads asynchronously; don't hold routing until
                // every page resource finishes loading.
                await new Promise(resolve => {
                    const timeout = setTimeout(resolve, 10000);
                    qrScript.addEventListener('load', () => {
                        clearTimeout(timeout);
                        resolve();
                    }, { once: true });
                    qrScript.addEventListener('error', () => {
                        clearTimeout(timeout);
                        resolve();
                    }, { once: true });
                    if (typeof QRCode !== 'undefined') {
                        clearTimeout(timeout);
                        resolve();
                    }
                });
            }

            if (typeof QRCode === 'undefined') {
                showError("QR library failed to load. Please refresh and try again.");
                return;
            }

            new QRCode(document.getElementById("qrcode"), {
                text: addAttemptTimestampToTr(targetUrl),
                width: 200,
                height: 200,
                correctLevel: QRCode.CorrectLevel.M
            });
        }
        return;
    }

    // --- ROUTE 2: STANDARD HTTPS PAYMENT GATEWAYS ---
    try {
        const parsedUrl = new URL(targetUrl);

        // Block every non-HTTPS scheme: data:, javascript:, blob:, ftp:, http:
        if (parsedUrl.protocol !== 'https:') {
            showError("Only HTTPS payment gateway links are permitted.");
            return;
        }

        const hostname = parsedUrl.hostname.toLowerCase();

        // Exact match only — no wildcard subdomain trust
        const isDomainTrusted = trustedDomains.some(domain =>
            hostname === domain
        );

        if (!isDomainTrusted) {
            showError("This payment gateway domain is not authorised. Redirect blocked.");
            return;
        }

        window.location.href = targetUrl;

    } catch (e) {
        showError("The payment link could not be parsed. Please check the URL.");
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', routePayment, { once: true });
} else {
    routePayment();
}
