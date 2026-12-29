> ⚠️ This repository is now deprecated. Use the [dtc-starter](https://github.com/medusajs/dtc-starter) instead.

<p align="center">
  <a href="https://www.medusajs.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://user-images.githubusercontent.com/59018053/229103275-b5e482bb-4601-46e6-8142-244f531cebdb.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    <img alt="Medusa logo" src="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    </picture>
  </a>
</p>
<h1 align="center">
  Medusa
</h1>

<h4 align="center">
  <a href="https://docs.medusajs.com">Documentation</a> |
  <a href="https://www.medusajs.com">Website</a>
</h4>

<p align="center">
  Building blocks for digital commerce
</p>
<p align="center">
  <a href="https://github.com/medusajs/medusa/blob/master/CONTRIBUTING.md">
    <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs welcome!" />
  </a>
    <a href="https://www.producthunt.com/posts/medusa"><img src="https://img.shields.io/badge/Product%20Hunt-%231%20Product%20of%20the%20Day-%23DA552E" alt="Product Hunt"></a>
  <a href="https://discord.gg/xpCwq3Kfn8">
    <img src="https://img.shields.io/badge/chat-on%20discord-7289DA.svg" alt="Discord Chat" />
  </a>
  <a href="https://twitter.com/intent/follow?screen_name=medusajs">
    <img src="https://img.shields.io/twitter/follow/medusajs.svg?label=Follow%20@medusajs" alt="Follow @medusajs" />
  </a>
</p>

## Compatibility

This starter is compatible with versions >= 2 of `@medusajs/medusa`. 

## Getting Started

Visit the [Quickstart Guide](https://docs.medusajs.com/learn/installation) to set up a server.

Visit the [Docs](https://docs.medusajs.com/learn/installation#get-started) to learn more about our system requirements.

## What is Medusa

Medusa is a set of commerce modules and tools that allow you to build rich, reliable, and performant commerce applications without reinventing core commerce logic. The modules can be customized and used to build advanced ecommerce stores, marketplaces, or any product that needs foundational commerce primitives. All modules are open-source and freely available on npm.

Learn more about [Medusa’s architecture](https://docs.medusajs.com/learn/introduction/architecture) and [commerce modules](https://docs.medusajs.com/learn/fundamentals/modules/commerce-modules) in the Docs.

## Build with AI Agents

### Claude Code Plugin

If you use AI agents like Claude Code, check out the [medusa-dev Claude Code plugin](https://github.com/medusajs/medusa-claude-plugins).

### Other Agents

If you use AI agents other than Claude Code, copy the [skills directory](https://github.com/medusajs/medusa-claude-plugins/tree/main/plugins/medusa-dev/skills) into your agent's relevant `skills` directory.

### MCP Server

You can also add the MCP server `https://docs.medusajs.com/mcp` to your AI agents to answer questions related to Medusa. The `medusa-dev` Claude Code plugin includes this MCP server by default.

## Community & Contributions

The community and core team are available in [GitHub Discussions](https://github.com/medusajs/medusa/discussions), where you can ask for support, discuss roadmap, and share ideas.

Join our [Discord server](https://discord.com/invite/medusajs) to meet other community members.

## Other channels

- [GitHub Issues](https://github.com/medusajs/medusa/issues)
- [Twitter](https://twitter.com/medusajs)
- [LinkedIn](https://www.linkedin.com/company/medusajs)
- [Medusa Blog](https://medusajs.com/blog/)

## Item 709 payment sandbox on testmedusa

Use a test database and keep the existing `DATABASE_URL`, `COOKIE_SECRET`, `STOREFRONT_URL` and `PUBLIC_BACKEND_URL` configured for testmedusa. If set, `CUSTOM_STOREFRONT_URL` overrides the storefront origin for unified checkout.

```dotenv
BUSINESS_ENVIRONMENT=test
UNIFIED_PAYMENT_CART_ENABLED=true
UNIFIED_PAYMENT_INVOICE_ENABLED=true
UNIFIED_PAYMENT_CARD_ENABLED=true
PAYPAL_ENABLED=true
PAYPAL_ENVIRONMENT=sandbox
OCEAN_ENABLED=true
OCEAN_ENVIRONMENT=sandbox
APPLEPAY_ENABLED=true
OCEAN_APPLEPAY_MODE=hosted
OCEAN_KLARNA_ENABLED=true
OCEAN_AFTERPAY_ENABLED=true
```

Set these variables with sandbox credentials on the test host only.

| Channel | Required variables |
| --- | --- |
| PayPal | `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID` |
| Embedded card | `OCEAN_ACCOUNT`, `OCEAN_TERMINAL`, `OCEAN_SECURE_CODE`, `OCEAN_PUBLIC_KEY` |
| Hosted Apple Pay | `OCEAN_ACCOUNT`, `OCEAN_APPLEPAY_TERMINAL`, `OCEAN_APPLEPAY_SECURE_CODE` |
| Klarna | `OCEAN_KLARNA_ACCOUNT`, `OCEAN_KLARNA_TERMINAL`, `OCEAN_KLARNA_SECURE_CODE` |
| Afterpay | `OCEAN_AFTERPAY_ACCOUNT`, `OCEAN_AFTERPAY_TERMINAL`, `OCEAN_AFTERPAY_SECURE_CODE` |

Saved `settings:payment-connections` take precedence over environment defaults. Verify both `paypal.environment` and `ocean.environment` are `sandbox`, the stored credentials belong to test accounts, and PayPal, Ocean and Apple Pay are enabled there and in `settings:payments`. Both installment methods follow the effective Ocean environment and read their own flags and credentials from the process environment. Only production can use legacy `WOO_KLARNA_*` or `WOO_AFTERPAY_*` fallback values.

Use fresh test intents. Existing intents retain their original gateway environment. Check that `GET /store/payment-policy` reports `ocean_sandbox`, `ocean_embedded.sandbox` and `applepay_hosted` as true. For an eligible unpaid USD checkout with US billing and shipping, `POST /store/payments/resolve` should list `paypal`, `ocean_card`, `applepay_hosted`, `klarna` and `afterpay`. Ocean [sandbox hosts](https://dev.oceanpayment.com/en/docs/introduction/environment/) are `test-secure.oceanpayment.com` for checkout and pending trade closure and `test-query.oceanpayment.com` for order queries.
