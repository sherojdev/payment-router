const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const routerSource = fs.readFileSync(path.join(root, 'router.js'), 'utf8');

function makeClassList() {
    const values = new Set();
    return {
        add(value) { values.add(value); },
        remove(value) { values.delete(value); },
        contains(value) { return values.has(value); }
    };
}

async function runRouter({ search, userAgent = 'Desktop Browser', maxTouchPoints = 0, qrLibrary = true }) {
    const ids = ['redirecting-state', 'desktop-state', 'mobile-fallback-state', 'retry-upi-button', 'error-state', 'error-message', 'qrcode', 'qrcode-library'];
    const elements = Object.fromEntries(ids.map(id => [id, { id, classList: makeClassList(), innerText: '', listeners: {}, addEventListener(name, callback) { this.listeners[name] = callback; } }]));
    elements['desktop-state'].classList.add('hidden');
    elements['mobile-fallback-state'].classList.add('hidden');
    elements['error-state'].classList.add('hidden');
    const redirectingContent = { h3: { innerText: '' }, p: { innerText: '' } };
    elements['redirecting-state'].querySelector = selector => redirectingContent[selector];

    const timers = [];
    const schedule = callback => {
        timers.push(callback);
        return timers.length;
    };

    const documentListeners = {};
    const document = {
        readyState: 'loading',
        visibilityState: 'visible',
        getElementById(id) { return elements[id]; },
        addEventListener(name, callback) { documentListeners[name] = callback; }
    };
    const location = { search, href: '' };
    const context = {
        document,
        window: { location },
        navigator: { userAgent, maxTouchPoints },
        URL,
        URLSearchParams,
        setTimeout: schedule,
        clearTimeout() {},
        QRCode: qrLibrary ? Object.assign(function QRCode(element, options) {
            element.qr = options;
        }, { CorrectLevel: { M: 0 } }) : undefined
    };

    vm.runInNewContext(routerSource, context, { filename: 'router.js' });
    const completed = documentListeners.DOMContentLoaded();
    await completed;
    return { elements, location, timers, documentListeners, redirectingContent };
}

test('encoded UPI link renders a desktop QR with all payment fields', async () => {
    const upi = 'upi://pay?pa=test-merchant@example&pn=Test User&am=875.00&cu=INR';
    const { elements } = await runRouter({ search: `?paymentLink=${encodeURIComponent(upi)}` });

    assert.equal(elements['desktop-state'].classList.contains('hidden'), false);
    assert.equal(elements['redirecting-state'].classList.contains('hidden'), true);
    assert.equal(elements.qrcode.qr.text, upi);
    assert.equal(elements['error-state'].classList.contains('hidden'), true);
});

test('raw UPI link preserves ampersand-delimited payment fields', async () => {
    const upi = 'upi://pay?pa=test-merchant@example&pn=Test%20User&am=875.00&cu=INR';
    const { elements } = await runRouter({ search: `?paymentLink=${upi}` });

    assert.equal(elements.qrcode.qr.text, upi);
    assert.equal(elements['desktop-state'].classList.contains('hidden'), false);
});

test('valid UPI link launches the native app on mobile', async () => {
    const upi = 'upi://pay?pa=test-merchant@example&am=875.00&cu=INR';
    const { location } = await runRouter({
        search: `?paymentLink=${encodeURIComponent(upi)}`,
        userAgent: 'Mozilla/5.0 (iPhone)',
        maxTouchPoints: 5
    });

    assert.equal(location.href, upi);
});

test('UPI mobile attempts append a fresh timestamp to tr and show a retry fallback', async () => {
    const upi = 'upi://pay?pa=test-merchant@example&am=875.00&cu=INR&tr=order-123';
    const { elements, location, timers, redirectingContent } = await runRouter({
        search: `?paymentLink=${encodeURIComponent(upi)}`,
        userAgent: 'Mozilla/5.0 (Android)',
        maxTouchPoints: 5
    });

    assert.match(location.href, /&tr=order-123-\d+$/);
    assert.equal(redirectingContent.h3.innerText, 'Opening your UPI app...');

    const firstAttempt = location.href;
    elements['retry-upi-button'].listeners.click();
    assert.match(location.href, /&tr=order-123-\d+$/);
    assert.notEqual(location.href, firstAttempt);

    timers[0]();
    assert.equal(elements['mobile-fallback-state'].classList.contains('hidden'), false);
});

test('Cashfree production and test hosts are allowed', async (t) => {
    for (const host of ['payments.cashfree.com', 'payments-test.cashfree.com']) {
        await t.test(host, async () => {
            const target = `https://${host}/links/example`;
            const { location } = await runRouter({ search: `?paymentLink=${encodeURIComponent(target)}` });
            assert.equal(location.href, target);
        });
    }
});

test('untrusted and non-HTTPS gateway URLs are blocked', async (t) => {
    const cases = [
        ['https://evil.example/pay', 'This payment gateway domain is not authorised. Redirect blocked.'],
        ['http://payments.cashfree.com/pay', 'Only HTTPS payment gateway links are permitted.']
    ];

    for (const [target, message] of cases) {
        await t.test(target, async () => {
            const { elements, location } = await runRouter({ search: `?paymentLink=${encodeURIComponent(target)}` });
            assert.equal(location.href, '');
            assert.equal(elements['error-state'].classList.contains('hidden'), false);
            assert.equal(elements['error-message'].innerText, message);
        });
    }
});

test('router SHA-256 stays synchronized across SRI and CSP declarations', () => {
    const expected = `sha256-${crypto.createHash('sha256').update(routerSource).digest('base64')}`;
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const headers = fs.readFileSync(path.join(root, '_headers'), 'utf8');

    assert.ok(html.includes(`integrity="${expected}"`));
    assert.ok(html.includes(`script-src '${expected}'`));
    assert.ok(headers.includes(`script-src '${expected}'`));
});
