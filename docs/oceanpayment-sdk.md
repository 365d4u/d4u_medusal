# Pinned Oceanpayment SDK

Source: https://secure.oceanpayment.com/pages/js/oceanpayment.js
Retrieved: 2026-09-23
Local asset: `/assets/vendor/oceanpayment-ef25ebb6a4ca.js`
SHA-256: `ef25ebb6a4ca7a7f137685cce26c1ebc732b91234e5909d6424fdeef4504bee9`

Both storefronts use locally patched SDKs. Init messages send only the parent origin. Each script scopes its current host, checks the active iframe and resets the host on every init. Apple Pay success callbacks are excluded for both method names. Its content-hashed filename permits a one-year immutable browser cache. Replace with a new hash filename when upgrading, update both the invoice template generator and payment script, and run the sandbox payment regression.

Public environment configuration is rendered in the invoice HTML. No separate `/api/config` request is needed. Private signing credentials remain on the backend. Card fields are served inside the provider iframe; their content must remain hosted by Oceanpayment. The iframe starts loading on page entry, before the payment method is selected.

Apple Pay SDK source: https://secure.oceanpayment.com/pages/js/oceanpayment-applepay.js
Local: `/assets/vendor/oceanpayment-applepay-3f8ed3de8b22.js`
SHA-256: `3f8ed3de8b224d0231df0ee7329fbb25be7de24f2253381e9c464591ba562c39`
