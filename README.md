# AutoKart UPI checkout

This is a static payment page. It does not call a backend API. It reads the existing `paymentLink` query parameter and uses the values in that link.

## Payment links

UPI links can be passed in the existing query format. Fully URL-encoding the inner UPI URL is recommended:

```text
https://your-checkout-host/payment-router/?paymentLink=upi%3A%2F%2Fpay%3Fpa%3Dmerchant%2540bank%26pn%3DMerchant%26am%3D600.00%26cu%3DINR%26tr%3D1798045051%26tn%3DOrder%25201798045051
```

The page reads the payee UPI ID (`pa`), account holder (`pn`), amount (`am`), currency (`cu`), order reference (`tr`), and note (`tn`) from the UPI URL. It displays the details, creates the QR in the browser, and does not automatically open a UPI app. Each generated QR appends a fresh timestamp to `tr` when that field is present.

HTTPS payment links continue to redirect to the allowlisted hosts `payments.cashfree.com` and `payments-test.cashfree.com`. Other hosts and non-HTTPS links are blocked.

Because the page uses the query string as its source, these values are not backend-verified and can be changed by editing the URL. The page does not show a verified badge and always leaves payment status pending. Customers should confirm the account holder and amount in their UPI app and check their AutoKart order for final payment status.

## Local preview

If the local server serves this repository as its web root, open `http://127.0.0.1:5500/?paymentLink=...`. If it serves the repository's parent directory, use `http://127.0.0.1:5500/payment-router/?paymentLink=...`. Deploy `index.html`, `router.js`, and `_headers` together.

The QR is generated in the browser with QRCode.js. The library is loaded with Subresource Integrity, and the QR image is not sent to a QR generation service.
