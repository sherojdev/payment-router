const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const routerSource = fs.readFileSync(path.join(root, 'router.js'), 'utf8');

function makeClassList(initiallyHidden = false) {
    const values = new Set(initiallyHidden ? ['hidden'] : []);
    return {
        add(value) { values.add(value); },
        remove(value) { values.delete(value); },
        contains(value) { return values.has(value); }
    };
}

function makeElement(id, initiallyHidden = false) {
    return {
        id,
        classList: makeClassList(initiallyHidden),
        innerText: '',
        value: '',
        dataset: {},
        listeners: {},
        disabled: false,
        addEventListener(name, callback) { this.listeners[name] = callback; },
        focus() { this.focused = true; },
        select() { this.selected = true; },
        click() { this.clicked = true; },
        remove() { this.removed = true; },
        querySelector(selector) {
            if (selector === 'canvas' && this.qr) return { toDataURL: () => 'data:image/png;base64,c2FtcGxl' };
            if (selector === 'img' && this.qr) return null;
            return null;
        }
    };
}

async function runPaymentPage({ search, clipboard = true } = {}) {
    const ids = [
        'loading-state', 'payment-state', 'error-state', 'error-title', 'error-message', 'qrcode',
        'copy-upi-button', 'download-qr-button', 'refresh-qr-button', 'copy-confirmation',
        'upi-id-copy', 'upi-id-copy-label', 'vendor-name', 'account-holder-name', 'amount',
        'upi-id-display', 'order-reference', 'payment-status', 'payment-status-text',
        'qr-instruction', 'qrcode-library'
    ];
    const elements = Object.fromEntries(ids.map(id => [id, makeElement(id)]));
    elements['payment-state'].classList.add('hidden');
    elements['error-state'].classList.add('hidden');
    elements['upi-id-copy'].classList.add('hidden');
    elements['upi-id-copy-label'].classList.add('hidden');

    const documentListeners = {};
    const createdElements = [];
    const document = {
        readyState: 'loading',
        getElementById(id) { return elements[id]; },
        addEventListener(name, callback) { documentListeners[name] = callback; },
        createElement(tag) {
            const element = makeElement(tag);
            element.tagName = tag.toUpperCase();
            createdElements.push(element);
            return element;
        },
        body: { appendChild(element) { this.lastAppended = element; } }
    };
    let copiedText = '';
    const navigator = {
        clipboard: clipboard ? { async writeText(value) { copiedText = value; } } : undefined
    };
    const window = { location: { search, href: '' }, isSecureContext: true };
    const context = {
        document,
        window,
        navigator,
        URL,
        URLSearchParams,
        Intl,
        setTimeout() { return 1; },
        clearTimeout() {},
        QRCode: Object.assign(function QRCode(element, options) {
            element.qr = options;
        }, { CorrectLevel: { M: 0 } })
    };

    vm.runInNewContext(routerSource, context, { filename: 'router.js' });
    await documentListeners.DOMContentLoaded();
    return { elements, window, context, createdElements, getCopiedText: () => copiedText };
}

const upiLink = 'upi://pay?pa=bulletinbible-3%40okaxis&pn=Shekhar%20Kumar&am=600.00&cu=INR&tn=Order%20123456&tr=PAY123456001';

test('parses paymentLink details and creates a timestamped UPI QR without opening an app', async () => {
    const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(upiLink)}` });
    const { elements, window } = result;

    assert.equal(elements['payment-state'].classList.contains('hidden'), false);
    assert.equal(elements['error-state'].classList.contains('hidden'), true);
    assert.equal(elements['vendor-name'].innerText, 'AutoKart');
    assert.equal(elements['account-holder-name'].innerText, 'Shekhar Kumar');
    assert.equal(elements.amount.innerText, '₹600.00');
    assert.equal(elements['upi-id-display'].innerText, 'bulletinbible-3@okaxis');
    assert.equal(elements['order-reference'].innerText, 'PAY123456001');
    assert.equal(elements['payment-status-text'].innerText, 'Payment status: Pending');
    assert.equal(window.location.href, '');

    const payload = new URLSearchParams(elements.qrcode.qr.text.slice('upi://pay?'.length));
    assert.equal(payload.get('pa'), 'bulletinbible-3@okaxis');
    assert.equal(payload.get('pn'), 'Shekhar Kumar');
    assert.equal(payload.get('am'), '600.00');
    assert.equal(payload.get('cu'), 'INR');
    assert.equal(payload.get('tn'), 'Order 123456');
    assert.match(payload.get('tr'), /^PAY123456001-\d+$/);
});

test('raw paymentLink parameters are preserved and parsed', async () => {
    const search = '?paymentLink=' + upiLink;
    const result = await runPaymentPage({ search });
    assert.equal(result.elements['upi-id-display'].innerText, 'bulletinbible-3@okaxis');
    assert.equal(result.elements['account-holder-name'].innerText, 'Shekhar Kumar');
    assert.equal(result.elements.qrcode.qr.text.includes('&tn=Order%20123456&'), true);
});

test('refreshing the QR generates a fresh transaction reference timestamp', async () => {
    const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(upiLink)}` });
    const first = new URLSearchParams(result.elements.qrcode.qr.text.slice('upi://pay?'.length)).get('tr');
    result.elements['refresh-qr-button'].listeners.click();
    const next = new URLSearchParams(result.elements.qrcode.qr.text.slice('upi://pay?'.length)).get('tr');
    assert.notEqual(next, first);
    assert.match(next, /^PAY123456001-\d+$/);
});

test('copy uses the exact UPI ID and reveals a selectable fallback when clipboard is unavailable', async (t) => {
    await t.test('clipboard available', async () => {
        const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(upiLink)}` });
        await result.elements['copy-upi-button'].listeners.click();
        assert.equal(result.getCopiedText(), 'bulletinbible-3@okaxis');
        assert.equal(result.elements['copy-confirmation'].innerText, 'UPI ID copied');
    });

    await t.test('clipboard unavailable', async () => {
        const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(upiLink)}`, clipboard: false });
        await result.elements['copy-upi-button'].listeners.click();
        assert.equal(result.elements['upi-id-copy'].value, 'bulletinbible-3@okaxis');
        assert.equal(result.elements['upi-id-copy'].selected, true);
        assert.equal(result.elements['upi-id-copy'].classList.contains('hidden'), false);
        assert.equal(result.elements['copy-confirmation'].dataset.error, 'true');
    });
});

test('download action creates a PNG file named for the payment reference', async () => {
    const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(upiLink)}` });
    result.elements['download-qr-button'].listeners.click();
    const link = result.createdElements[0];
    assert.equal(link.download, 'AutoKart-order-PAY123456001-upi-qr.png');
    assert.equal(link.href, 'data:image/png;base64,c2FtcGxl');
    assert.equal(link.clicked, true);
    assert.equal(link.removed, true);
});

test('rejects invalid UPI amount, ID, and unsupported currency', async (t) => {
    const cases = [
        ['invalid amount', upiLink.replace('am=600.00', 'am=0'), 'Payment amount is invalid'],
        ['invalid UPI ID', upiLink.replace('bulletinbible-3%40okaxis', 'not-a-vpa'), 'UPI ID is invalid'],
        ['unsupported currency', upiLink.replace('cu=INR', 'cu=USD'), 'Currency is not supported']
    ];
    for (const [label, link, title] of cases) {
        await t.test(label, async () => {
            const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(link)}` });
            assert.equal(result.elements['error-state'].classList.contains('hidden'), false);
            assert.equal(result.elements['error-title'].innerText, title);
        });
    }
});

test('keeps trusted HTTPS paymentLink gateways routed to their provider', async (t) => {
    for (const host of ['payments.cashfree.com', 'payments-test.cashfree.com']) {
        await t.test(host, async () => {
            const target = `https://${host}/links/example`;
            const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(target)}` });
            assert.equal(result.window.location.href, target);
        });
    }
});

test('blocks untrusted and non-HTTPS paymentLink targets', async (t) => {
    const cases = [
        ['https://evil.example/pay', 'Payment provider unavailable'],
        ['http://payments.cashfree.com/pay', 'Payment provider unavailable']
    ];
    for (const [target, title] of cases) {
        await t.test(target, async () => {
            const result = await runPaymentPage({ search: `?paymentLink=${encodeURIComponent(target)}` });
            assert.equal(result.window.location.href, '');
            assert.equal(result.elements['error-title'].innerText, title);
        });
    }
});

test('shows a clear error when paymentLink is missing', async () => {
    const result = await runPaymentPage({ search: '?orderId=PAY123456001' });
    assert.equal(result.elements['error-title'].innerText, 'Payment link is missing');
});

test('router SHA-256 stays synchronized across SRI and CSP declarations', () => {
    const expected = `sha256-${crypto.createHash('sha256').update(routerSource).digest('base64')}`;
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const headers = fs.readFileSync(path.join(root, '_headers'), 'utf8');

    assert.ok(html.includes(`integrity="${expected}"`));
    assert.ok(html.includes(`script-src '${expected}'`));
    assert.ok(headers.includes(`script-src '${expected}'`));
});
