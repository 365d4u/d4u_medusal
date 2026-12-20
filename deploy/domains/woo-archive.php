<?php
/**
 * Plugin Name: 365D4U legacy store
 * Description: Keep old catalogue and staff access, send all new checkout traffic to the primary storefront.
 */
defined('ABSPATH') || exit;
if (defined('WP_CLI') && WP_CLI) return;
if (!defined('DISABLE_WP_CRON')) define('DISABLE_WP_CRON', true);
add_filter('action_scheduler_allow_async_request_runner', '__return_false', 1000);
add_filter('woocommerce_available_payment_gateways', '__return_empty_array', 1000);
add_filter('woocommerce_add_to_cart_validation', '__return_false', 1000);
add_filter('woocommerce_is_purchasable', '__return_false', 1000);
add_filter('woocommerce_variation_is_purchasable', '__return_false', 1000);
add_filter('woocommerce_get_checkout_url', static function () { return 'https://www.365d4u.com/checkout'; }, 1000);
add_action('woocommerce_before_checkout_process', static function () {
    throw new Exception('Checkout is available at https://www.365d4u.com/checkout');
}, 1);
add_action('template_redirect', static function () {
    if (function_exists('is_checkout') && is_checkout()) {
        wp_redirect('https://www.365d4u.com/checkout', 302);
        exit;
    }
}, 1);
add_filter('rest_pre_dispatch', static function ($result, $server, $request) {
    $path = $request->get_route();
    if (preg_match('~^/(?:wc/store/(?:v[0-9]+/)?(?:checkout|cart)|cus365d/[^/]+/auto_create_order)(?:/|$)~i', $path)
        && !in_array($request->get_method(), ['GET','HEAD','OPTIONS'], true)) {
        return new WP_Error('primary_checkout', 'Use the primary store for orders.', ['status'=>409]);
    }
    if (preg_match('~^/wc/v[0-9]+/orders/?$~i', $path) && $request->get_method()==='POST') {
        return new WP_Error('primary_checkout', 'Create orders at www.365d4u.com.', ['status'=>409]);
    }
    return $result;
}, 1, 3);
