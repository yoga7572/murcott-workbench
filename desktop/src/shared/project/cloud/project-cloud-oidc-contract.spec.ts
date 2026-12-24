import { describe, expect, it } from 'vitest'
import {
  buildAwsOidcTrustPolicyJson,
  buildProjectOidcClaims,
  MURCOTT_CLOUD_OIDC_AUDIENCE,
  MURCOTT_CLOUD_OIDC_ISSUER
} from './project-cloud-oidc-contract'
import {
  resolveCloudSnapshotBuildPolicy,
  unifyLegacyCloudProject
} from './project-cloud-target-adapter'

describe('Project Cloud OIDC contract & snapshot hygiene', () => {
  it('mints short-lived principal-scoped OIDC claims and least-privilege AWS trust policy', () => {
    const claims = buildProjectOidcClaims({
      orgId: 'org_acme',
      projectId: 'proj_123',
      principalKind: 'bot',
      principalId: 'bot_deploy',
      nowSeconds: 1_700_000_000
    })
    expect(claims.iss).toBe(MURCOTT_CLOUD_OIDC_ISSUER)
    expect(claims.aud).toBe(MURCOTT_CLOUD_OIDC_AUDIENCE)
    expect(claims.sub).toBe('org:org_acme:project:proj_123:principal:bot:bot_deploy')
    expect(claims.exp - claims.iat).toBe(300)

    const policy = JSON.parse(
      buildAwsOidcTrustPolicyJson({
        orgId: 'org_acme',
        projectId: 'proj_123',
        awsAccountId: '123456789012'
      })
    )
    expect(policy.Statement[0].Principal.Federated).toBe(
      'arn:aws:iam::123456789012:oidc-provider/oidc.murcott.invalid'
    )
    expect(policy.Statement[0].Condition.StringLike['oidc.murcott.invalid:sub']).toBe(
      'org:org_acme:project:proj_123:principal:*'
    )
  })

  it('excludes runtime-only secrets from snapshot builds and preserves initialize script', () => {
    const project = unifyLegacyCloudProject({
      environment: {
        id: 'env_1',
        name: 'Acme Cloud',
        repos: [{ url: 'https://github.com/acme/api.git' }],
        installScript: 'pnpm install --frozen-lockfile',
        envVarNames: ['NPM_TOKEN']
      }
    })
    project.config = {
      ...project.config,
      secretDeclarations: [
        { name: 'NPM_TOKEN', required: true, stage: 'build' },
        { name: 'BUILD_AND_RUN', required: true, stage: 'both' },
        { name: 'PROD_DB_URL', required: true, stage: 'runtime' },
        { name: 'DEFAULT_RUNTIME_SECRET', required: true }
      ]
    }
    const buildPolicy = resolveCloudSnapshotBuildPolicy({ project })
    expect(buildPolicy.initializeScript).toBe('pnpm install --frozen-lockfile')
    expect(buildPolicy.allowedBuildSecretNames).toEqual(['NPM_TOKEN', 'BUILD_AND_RUN'])
  })
})
