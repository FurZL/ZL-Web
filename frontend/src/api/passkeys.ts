import { request } from './client'

export interface PasskeyItem {
  id: string
  device_name: string
  aaguid: string | null
  transports: string[]
  backup_eligible: boolean
  backup_state: boolean
  last_used_at: string | null
  created_at: string | null
}

export interface PasskeyListResponse {
  items: PasskeyItem[]
  recovery_codes_remaining: number
  admin_require_mfa: boolean
}

export interface PasskeySessionResponse {
  access_token: string
  refresh_token?: string
  token_type: string
  expires_in: number
  amr?: string[]
  user: {
    id: string
    uid?: number
    username: string
    display_name: string
    role: string
    avatar_url?: string | null
    bio?: string
  }
}

export function listMyPasskeys() {
  return request<PasskeyListResponse>({
    method: 'GET',
    url: '/auth/passkeys',
  })
}

export function beginPasskeyRegister() {
  return request<{ challenge_id: string; options: Record<string, unknown> }>({
    method: 'POST',
    url: '/auth/passkeys/register/options',
    data: {},
  })
}

export function finishPasskeyRegister(payload: {
  challenge_id: string
  credential: Record<string, unknown> | string
  device_name?: string
  transports?: string[]
}) {
  return request<{ passkey: PasskeyItem; recovery_codes?: string[] }>({
    method: 'POST',
    url: '/auth/passkeys/register/verify',
    data: payload,
  })
}

export function renamePasskey(passkeyId: string, deviceName: string) {
  return request<{ passkey: PasskeyItem }>({
    method: 'PATCH',
    url: `/auth/passkeys/${passkeyId}`,
    data: { device_name: deviceName },
  })
}

export function deletePasskey(passkeyId: string) {
  return request<{ message: string }>({
    method: 'DELETE',
    url: `/auth/passkeys/${passkeyId}`,
  })
}

export function regenerateRecoveryCodes(currentPassword: string) {
  return request<{ recovery_codes: string[] }>({
    method: 'POST',
    url: '/auth/passkeys/recovery-codes/regenerate',
    data: { current_password: currentPassword },
  })
}

export function beginPasskeyLogin(account?: string) {
  return request<{ challenge_id: string; options: Record<string, unknown> }>({
    method: 'POST',
    url: '/auth/passkeys/login/options',
    data: { account: account?.trim() || undefined },
  })
}

export function finishPasskeyLogin(challengeId: string, credential: Record<string, unknown> | string) {
  return request<PasskeySessionResponse>({
    method: 'POST',
    url: '/auth/passkeys/login/verify',
    data: { challenge_id: challengeId, credential },
  })
}

export function beginMfaPasskey(mfaToken: string) {
  return request<{ challenge_id: string; options: Record<string, unknown> }>({
    method: 'POST',
    url: '/auth/passkeys/mfa/options',
    data: { mfa_token: mfaToken },
  })
}

export function finishMfaPasskey(
  mfaToken: string,
  challengeId: string,
  credential: Record<string, unknown> | string,
) {
  return request<PasskeySessionResponse>({
    method: 'POST',
    url: '/auth/passkeys/mfa/verify',
    data: { mfa_token: mfaToken, challenge_id: challengeId, credential },
  })
}

export function finishMfaRecovery(mfaToken: string, recoveryCode: string) {
  return request<PasskeySessionResponse>({
    method: 'POST',
    url: '/auth/passkeys/mfa/recovery',
    data: { mfa_token: mfaToken, recovery_code: recoveryCode },
  })
}
