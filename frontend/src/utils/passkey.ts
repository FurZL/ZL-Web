/**
 * 统一 WebAuthn / Passkey 适配层：
 * - 普通 Web 浏览器：调用标准 navigator.credentials（支持指纹 / 面容 / Windows Hello / 硬件密钥）；
 * - Capacitor Android 原生 App：桥接原生 PasskeyPlugin（Android Jetpack Credential Manager）。
 */
import { registerPlugin } from '@capacitor/core'
import { isNativeApp } from '@/utils/native'

interface NativePasskeyPlugin {
  isAvailable(): Promise<{ available: boolean; reason?: string }>
  createPasskey(options: { optionsJson: string }): Promise<{ credentialJson: string }>
  getPasskey(options: { optionsJson: string }): Promise<{ credentialJson: string }>
}

const PasskeyNative = registerPlugin<NativePasskeyPlugin>('Passkey')

function base64UrlToBuffer(value: string): ArrayBuffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + pad)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

function bufferToBase64Url(buf: ArrayBuffer | null | undefined): string {
  if (!buf) return ''
  const bytes = new Uint8Array(buf)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function normalizePasskeyError(err: unknown): Error {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'AbortError') {
      return new Error('已取消通行密钥验证')
    }
    if (err.name === 'InvalidStateError') {
      return new Error('当前设备已绑定过该通行密钥')
    }
    if (err.name === 'SecurityError') {
      return new Error('当前域名或环境不支持通行密钥')
    }
  }
  const msg = err instanceof Error ? err.message : String(err || '')
  if (msg.includes('USER_CANCELED') || msg.includes('CANCELED')) {
    return new Error('已取消通行密钥验证')
  }
  if (msg.includes('NO_CREDENTIAL')) {
    return new Error('当前设备未找到可用通行密钥，请先使用密码登录并在个人空间绑定')
  }
  if (msg.includes('UNSUPPORTED') || msg.includes('NO_PROVIDER')) {
    return new Error('当前设备暂未配置系统通行密钥服务，请使用账号密码或第三方登录')
  }
  return err instanceof Error ? err : new Error(msg || '通行密钥操作失败')
}

export async function isPasskeySupported(): Promise<boolean> {
  if (isNativeApp()) {
    try {
      const res = await PasskeyNative.isAvailable()
      return Boolean(res?.available)
    } catch {
      return false
    }
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.credentials)
  )
}

export function suggestDeviceName(): string {
  if (isNativeApp()) return 'ZL-FUR Android 设备'
  if (typeof navigator === 'undefined') return '我的通行密钥'
  const ua = navigator.userAgent
  if (/iPhone|iPad/i.test(ua)) return 'iPhone / iPad 通行密钥'
  if (/Android/i.test(ua)) return 'Android 浏览器通行密钥'
  if (/Windows/i.test(ua)) return 'Windows Hello 通行密钥'
  if (/Mac OS X/i.test(ua)) return 'Mac Touch ID 通行密钥'
  return '浏览器通行密钥'
}

export async function createPasskeyCredential(
  rawOptions: Record<string, unknown>,
): Promise<{ credential: Record<string, unknown>; transports: string[] }> {
  try {
    if (isNativeApp()) {
      const { credentialJson } = await PasskeyNative.createPasskey({
        optionsJson: JSON.stringify(rawOptions),
      })
      const parsed = JSON.parse(credentialJson) as Record<string, unknown>
      const resp = (parsed.response ?? {}) as Record<string, unknown>
      const transports = Array.isArray(resp.transports)
        ? resp.transports.filter((x): x is string => typeof x === 'string')
        : ['internal']
      return { credential: parsed, transports }
    }

    const userObj = (rawOptions.user ?? {}) as Record<string, unknown>
    const excludeList = Array.isArray(rawOptions.excludeCredentials)
      ? (rawOptions.excludeCredentials as Array<Record<string, unknown>>)
      : []

    const publicKey: PublicKeyCredentialCreationOptions = {
      ...(rawOptions as unknown as PublicKeyCredentialCreationOptions),
      challenge: base64UrlToBuffer(String(rawOptions.challenge ?? '')),
      user: {
        ...(userObj as unknown as PublicKeyCredentialUserEntity),
        id: base64UrlToBuffer(String(userObj.id ?? '')),
      },
      excludeCredentials: excludeList.map((item) => ({
        ...(item as unknown as PublicKeyCredentialDescriptor),
        id: base64UrlToBuffer(String(item.id ?? '')),
      })),
    }

    const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null
    if (!cred) {
      throw new Error('已取消通行密钥创建')
    }
    const response = cred.response as AuthenticatorAttestationResponse
    const transports = typeof response.getTransports === 'function' ? response.getTransports() : []
    return {
      credential: {
        id: cred.id,
        rawId: bufferToBase64Url(cred.rawId),
        type: cred.type,
        authenticatorAttachment: (cred as unknown as { authenticatorAttachment?: string }).authenticatorAttachment ?? undefined,
        response: {
          clientDataJSON: bufferToBase64Url(response.clientDataJSON),
          attestationObject: bufferToBase64Url(response.attestationObject),
          transports,
        },
        clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
      },
      transports,
    }
  } catch (err) {
    throw normalizePasskeyError(err)
  }
}

export async function getPasskeyAssertion(
  rawOptions: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    if (isNativeApp()) {
      const { credentialJson } = await PasskeyNative.getPasskey({
        optionsJson: JSON.stringify(rawOptions),
      })
      return JSON.parse(credentialJson) as Record<string, unknown>
    }

    const allowList = Array.isArray(rawOptions.allowCredentials)
      ? (rawOptions.allowCredentials as Array<Record<string, unknown>>)
      : undefined

    const publicKey: PublicKeyCredentialRequestOptions = {
      ...(rawOptions as unknown as PublicKeyCredentialRequestOptions),
      challenge: base64UrlToBuffer(String(rawOptions.challenge ?? '')),
      ...(allowList
        ? {
            allowCredentials: allowList.map((item) => ({
              ...(item as unknown as PublicKeyCredentialDescriptor),
              id: base64UrlToBuffer(String(item.id ?? '')),
            })),
          }
        : {}),
    }

    const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null
    if (!cred) {
      throw new Error('已取消通行密钥验证')
    }
    const response = cred.response as AuthenticatorAssertionResponse
    return {
      id: cred.id,
      rawId: bufferToBase64Url(cred.rawId),
      type: cred.type,
      authenticatorAttachment: (cred as unknown as { authenticatorAttachment?: string }).authenticatorAttachment ?? undefined,
      response: {
        clientDataJSON: bufferToBase64Url(response.clientDataJSON),
        authenticatorData: bufferToBase64Url(response.authenticatorData),
        signature: bufferToBase64Url(response.signature),
        userHandle: response.userHandle ? bufferToBase64Url(response.userHandle) : null,
      },
      clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    }
  } catch (err) {
    throw normalizePasskeyError(err)
  }
}
