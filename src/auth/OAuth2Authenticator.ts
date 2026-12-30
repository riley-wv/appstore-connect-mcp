/**
 * OAuth 2.1 Authenticator for Apple Store Connect MCP Server
 * Implements JWT validation with Auth0 integration
 * Supports both JWT and opaque access tokens
 */

import jwt, { JwtPayload } from 'jsonwebtoken'
import jwksClient from 'jwks-rsa'
import fetch from 'node-fetch'
import {
  OAuthConfig,
  AuthContext,
  JWTPayload,
  TokenIntrospectionRequest,
  TokenIntrospectionResponse,
  OAuthError
} from './types.js'

/**
 * Whether a token is a signed JWT: three parts separated by dots. Auth0's opaque tokens have
 * no dots, or five parts when they are encrypted JWTs that only Auth0 can read.
 */
function isJWT(token: string): boolean {
  return token.split('.').length === 3
}

export class OAuth2Authenticator {
  private jwksClient?: jwksClient.JwksClient
  private cache = new Map<string, { context: AuthContext, expires: number }>()
  
  constructor(private config: OAuthConfig) {
    if (config.enabled && config.jwksUri) {
      this.jwksClient = jwksClient({
        jwksUri: config.jwksUri,
        cache: true,
        cacheMaxAge: 600000, // 10 minutes
        rateLimit: true,
        jwksRequestsPerMinute: 10
      })
    }
  }

  /**
   * Authenticate request using Bearer token
   */
  async authenticate(authHeader?: string): Promise<AuthContext> {
    if (!this.config.enabled) {
      return { isAuthenticated: true } // Auth disabled, allow all
    }

    if (!authHeader) {
      throw this.createAuthError('invalid_request', 'Missing Authorization header')
    }

    const parts = authHeader.split(' ')
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
      throw this.createAuthError('invalid_request', 'Invalid Authorization header format')
    }

    const token = parts[1]
    
    // Check cache first
    const cached = this.cache.get(token)
    if (cached && cached.expires > Date.now()) {
      return cached.context
    }

    let context: AuthContext

    if (isJWT(token)) {
      // The verdict on a JWT is final. /userinfo vouches for any live token from the issuer,
      // whichever API it is for, so asking it about a rejected JWT would undo the rejection.
      try {
        context = await this.validateJWT(token)
        console.log('✅ JWT validation successful')
      } catch (error) {
        console.error('❌ JWT validation failed:', error instanceof Error ? error.message : String(error))
        throw this.createAuthError('invalid_token', 'JWT validation failed')
      }
    } else {
      try {
        context = await this.validateOpaqueToken(token)
      } catch (opaqueError) {
        console.error('❌ Opaque token validation failed:', opaqueError instanceof Error ? opaqueError.message : String(opaqueError))
        console.error('   Token preview:', token.substring(0, 20) + '...')
        throw this.createAuthError('invalid_token', 'Opaque token validation failed')
      }
    }

    // Cache successful authentication for 5 minutes
    this.cache.set(token, {
      context,
      expires: Date.now() + 300000
    })

    return context
  }

  /**
   * Validate JWT token using JWKS
   */
  private async validateJWT(token: string): Promise<AuthContext> {
    if (!this.jwksClient) {
      throw new Error('JWKS client not configured')
    }

    // jsonwebtoken skips the audience or issuer check when the option is empty.
    const { audience, issuer } = this.config
    if (!audience || !issuer) {
      throw new Error('OAuth audience and issuer must be configured')
    }

    // Auth0 puts a trailing slash on the issuer in its tokens; the configured one may lack it.
    const issuerWithoutSlash = issuer.replace(/\/+$/, '')

    return new Promise((resolve, reject) => {
      jwt.verify(token, this.getSigningKey.bind(this), {
        audience,
        issuer: [issuerWithoutSlash, `${issuerWithoutSlash}/`],
        algorithms: ['RS256', 'ES256']
      }, (err: any, decoded: any) => {
        if (err) {
          reject(err)
          return
        }

        const payload = decoded as JWTPayload
        
        // Validate required claims
        if (!payload.sub || !payload.aud || !payload.iss) {
          reject(new Error('Missing required JWT claims'))
          return
        }

        resolve({
          isAuthenticated: true,
          user: {
            id: payload.sub,
            email: payload.email,
            name: payload.name,
            roles: payload.roles || []
          },
          token: {
            type: 'Bearer',
            value: token,
            scope: payload.scope,
            expiresAt: new Date(payload.exp * 1000)
          },
          client: payload.client_id ? {
            id: payload.client_id
          } : undefined
        })
      })
    })
  }

  /**
   * Get signing key from JWKS endpoint. jsonwebtoken waits for the callback and ignores a
   * returned promise.
   */
  private getSigningKey(header: jwt.JwtHeader, callback: jwt.SigningKeyCallback): void {
    if (!this.jwksClient) {
      callback(new Error('JWKS client not configured'))
      return
    }

    this.jwksClient.getSigningKey(header.kid, (err, key) => {
      if (err || !key) {
        callback(err ?? new Error('Signing key not found'))
        return
      }
      callback(null, key.getPublicKey())
    })
  }

  /**
   * Validate opaque access token using Auth0's userinfo endpoint
   *
   * This proves that the issuer issued the token and that it is still live, not that it was
   * issued for this server: the response names the user, but no audience, client or scope.
   */
  private async validateOpaqueToken(token: string): Promise<AuthContext> {
    // For Auth0 opaque tokens, use the /userinfo endpoint
    const userinfoEndpoint = `${this.config.issuer}/userinfo`
    
    console.log(`🔍 Validating opaque token via userinfo endpoint: ${userinfoEndpoint}`)

    try {
      const response = await fetch(userinfoEndpoint, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}` // Use the token itself for Auth0 userinfo
        }
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error(`❌ Auth0 userinfo validation failed: ${response.status} ${errorText}`)
        throw new Error(`Token validation failed: ${response.status} ${response.statusText}`)
      }

      const userInfo = await response.json() as any
      console.log(`✅ Token validation successful via Auth0 userinfo endpoint`)
      console.log(`  ↳ User ID: ${userInfo.sub}`)
      console.log(`  ↳ Email: ${userInfo.email || 'N/A'}`)
      console.log(`  ↳ Name: ${userInfo.name || 'N/A'}`)

      return {
        isAuthenticated: true,
        user: {
          id: userInfo.sub || 'unknown',
          email: userInfo.email,
          name: userInfo.name,
          roles: userInfo.roles || []
        },
        token: {
          type: 'Bearer',
          value: token,
          scope: 'mcp:read mcp:write mcp:admin', // Assume full access for valid tokens
          expiresAt: userInfo.exp ? new Date(userInfo.exp * 1000) : undefined
        }
      }
    } catch (error) {
      console.error(`❌ Token validation via Auth0 userinfo failed:`, error instanceof Error ? error.message : String(error))
      throw new Error('Token validation failed')
    }
  }

  /**
   * Check if user has required scope
   */
  hasScope(context: AuthContext, requiredScope: string): boolean {
    if (!this.config.enabled) return true
    
    const scopes = context.token?.scope?.split(' ') || []
    return scopes.includes(requiredScope)
  }

  /**
   * Create standardized OAuth error
   */
  private createAuthError(error: string, description?: string): Error {
    const authError = new Error(description || error) as Error & { oauth: OAuthError }
    authError.oauth = {
      error,
      error_description: description
    }
    return authError
  }

  /**
   * Clear authentication cache
   */
  clearCache(): void {
    this.cache.clear()
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): { size: number, hitRate?: number } {
    return {
      size: this.cache.size
    }
  }
}