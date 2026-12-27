import { request } from './client'
import type { OauthProviderId, OauthProviderInfo, OauthResolveResult } from '@/types'

export function getOauthProviders() {
  return request<{ providers: OauthProviderInfo[]; frontend_base_url: string }>({
    method: 'GET',
    url: '/auth/oauth/providers',
  })
}

export function startOauthLogin(provider: OauthProviderId, verificationToken: string, returnTo?: string) {
  return request<{ authorize_url: string }>({
    method: 'POST',
    url: `/auth/oauth/${provider}/start`,
    data: {
      verification_token: verificationToken || undefined,
      return_to: returnTo || undefined,
    },
  })
}

export function startOauthBind(provider: OauthProviderId, verificationToken: string, returnTo?: string) {
  return request<{ authorize_url: string }>({
    method: 'POST',
    url: `/auth/oauth/${provider}/bind-start`,
    data: {
      verification_token: verificationToken || undefined,
      return_to: returnTo || undefined,
    },
  })
}

export function exchangeOauthCallback(provider: OauthProviderId, code: string, state: string) {
  return request<OauthResolveResult>({
    method: 'GET',
    url: `/auth/oauth/${provider}/callback`,
    params: { code, state },
  })
}

export function bindOauthWithAccount(
  provider: OauthProviderId,
  oauthToken: string,
  account: string,
  password: string,
  verificationToken: string,
  useMatchedAccount = false,
) {
  return request<OauthResolveResult>({
    method: 'POST',
    url: `/auth/oauth/${provider}/bind`,
    data: {
      oauth_token: oauthToken,
      account,
      password,
      use_matched_account: useMatchedAccount,
      verification_token: verificationToken,
    },
  })
}

export interface VdsRegisterPayload {
  oauth_token: string
  username: string
  password: string
  password_confirm: string
  use_vds_nickname: boolean
  display_name: string
  use_vds_avatar: boolean
  email: string
  email_code: string
  phone: string
  phone_code: string
  applied_role: string | null
  application_reason: string | null
  application_portfolio: string | null
  terms_accepted: boolean
  privacy_accepted: boolean
  terms_version: string
  privacy_version: string
}

export function registerWithVds(payload: VdsRegisterPayload) {
  return request<OauthResolveResult>({
    method: 'POST',
    url: '/auth/oauth/vds/register',
    data: payload,
  })
}

export function startQqLogin(verificationToken: string, returnTo?: string) {
  return startOauthLogin('qq', verificationToken, returnTo)
}

export function startQqBind(verificationToken: string, returnTo?: string) {
  return startOauthBind('qq', verificationToken, returnTo)
}

export function exchangeQqCallback(code: string, state: string) {
  return exchangeOauthCallback('qq', code, state)
}

export function bindQqWithAccount(
  oauthToken: string,
  account: string,
  password: string,
  verificationToken: string,
) {
  return bindOauthWithAccount('qq', oauthToken, account, password, verificationToken)
}

export function startVdsLogin(verificationToken: string, returnTo?: string) {
  return startOauthLogin('vds', verificationToken, returnTo)
}

export function startVdsBind(verificationToken: string, returnTo?: string) {
  return startOauthBind('vds', verificationToken, returnTo)
}

export function getMyThirdPartyBindings() {
  return request<{ items: import('@/types').ThirdPartyBinding[] }>({
    method: 'GET',
    url: '/profile/me/third-party',
  })
}

export function deleteMyThirdPartyBinding(provider: string) {
  return request<{ message: string }>({
    method: 'DELETE',
    url: `/profile/me/third-party/${provider}`,
  })
}
