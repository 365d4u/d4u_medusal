import type { SmsChannelConfig, SmsProvider } from '../../../shared/contracts/comms'

export type SmsRoute = { provider: SmsProvider; channelAccountId?: string }

export function resolveSmsRoute(
  templateKey: string,
  config: Pick<SmsChannelConfig, 'routing_policy'>,
  explicitOverride?: SmsProvider,
): SmsRoute[] {
  const policy = config.routing_policy
  const template = Object.hasOwn(policy.template_overrides, templateKey)
    ? policy.template_overrides[templateKey]
    : undefined
  const primary = template?.provider ?? policy.default_provider
  const account = template ? template.channel_account_id : policy.default_channel_account_id
  const fallback =
    template?.fallback_provider === undefined ? policy.fallback_provider : template.fallback_provider
  const fallbackAccount =
    template?.fallback_channel_account_id === undefined && fallback === policy.fallback_provider
      ? policy.fallback_channel_account_id
      : template?.fallback_channel_account_id
  const route = (provider: SmsProvider, id?: string | null): SmsRoute =>
    id ? { provider, channelAccountId: id } : { provider }
  // Operator probes are single-provider. Never silently test another channel.
  if (explicitOverride && explicitOverride !== primary) {
    if (explicitOverride === fallback) return [route(explicitOverride, fallbackAccount)]
    if (explicitOverride === policy.default_provider)
      return [route(explicitOverride, policy.default_channel_account_id)]
    if (explicitOverride === policy.fallback_provider)
      return [route(explicitOverride, policy.fallback_channel_account_id)]
    return [route(explicitOverride)]
  }
  const chain = [route(primary, account)]
  if (!explicitOverride && fallback && fallback !== primary) chain.push(route(fallback, fallbackAccount))
  return chain
}
