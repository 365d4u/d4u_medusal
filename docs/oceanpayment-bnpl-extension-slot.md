# Oceanpayment installments and hosted Apple Pay

Cart checkout and invoice payment support the following Oceanpayment providers. The custom deposit card flow continues to use the methods supported by its own endpoint.

| Provider | Legacy Woo gateway | Cart action | Invoice session |
| --- | --- | --- | --- |
| `pp_oceanpayment-klarna_oceanpayment` | `oceanpayment_klarana` | `ocean_redirect` | installment, Klarna |
| `pp_oceanpayment-afterpay_oceanpayment` | `oceanpayment_afterpay` | `ocean_redirect` | installment, Afterpay |
| `pp_oceanpayment-applepay_oceanpayment` | `oceanapplepay` | `ocean_hosted` when hosted | hosted, ApplePay |

The backend advertises each installment provider only when Oceanpayment is enabled in production, its individual enable flag is set and the corresponding Woo terminal is configured. Checkout requires US billing and USD. Respect the server's Oceanpayment policy, including the default $1000 threshold and any authorized invoice exemption. Disabling new sessions leaves receipt verification available for outstanding payments.

The server calculates item, tax and shipping totals and validates the trade response before returning a redirect. Clients check the method and gateway destination. Hosted Apple Pay submits the signed fields to the configured gateway. Only embedded Apple Pay requires the browser's Apple Pay API. Payment completion depends on verified server receipts.

## Payment artwork

The footer uses all 13 badges from the R2 payment-badges directory, with Klarna between Discover and UnionPay Debit Card. Item 301 controls only this footer strip. Checkout and invoice pages keep the existing production artwork, including the nine local card PNGs, the wallet icons, `/brand/klarna.svg` and `/brand/checkout/cash.svg`. The footer display flag has no effect on payment availability, method selection or execution.
