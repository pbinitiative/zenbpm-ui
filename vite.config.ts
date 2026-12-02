import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import i18nTypesPlugin from './scripts/generate-i18n-types.mjs'

interface BuildMetadata {
  version: string
  commit: string
  branch: string
  time: string
}

const unknownBuildMetadata = 'unknown'

const runGit = (args: string[]): string | undefined => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined
  } catch {
    return undefined
  }
}

const getApiVersion = (): string => {
  try {
    const apiDefinition = readFileSync(path.resolve(__dirname, 'openapi/api.yaml'), 'utf8')
    const infoSection = apiDefinition.match(/^info:\s*$([\s\S]*?)(?=^\S)/m)?.[1]
    return infoSection?.match(/^\s+version:\s*["']?([^\s"'#]+)["']?/m)?.[1] ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

const getBuildCommit = (): string => {
  const commit = process.env.VITE_BUILD_COMMIT?.trim() || runGit(['rev-parse', 'HEAD'])
  return commit?.slice(0, 12) || unknownBuildMetadata
}

const getBuildBranch = (): string =>
  process.env.VITE_BUILD_BRANCH?.trim() || runGit(['branch', '--show-current']) || unknownBuildMetadata

const getBuildTime = (): string =>
  process.env.VITE_BUILD_TIME?.trim() || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

const buildMetadata: BuildMetadata = {
  version: getApiVersion(),
  commit: getBuildCommit(),
  branch: getBuildBranch(),
  time: getBuildTime(),
}

const defaultApiBaseUrl = 'http://localhost:8080/v1'
const defaultProxyTarget = new URL(defaultApiBaseUrl).origin

// Marks requests which this server has already proxied, to detect a proxy target that is this server itself.
const proxyLoopHeader = 'x-zenbpm-dev-proxy'
const proxyLoopToken = randomUUID()

// Keeps a password in the value out of terminal and CI logs: hides everything up to the last "@".
const redactCredentials = (value: string): string => value.replace(/^.*@/s, '***@')

// The app calls the relative path /v1, so the dev and preview servers proxy /v1 and /system/ to the origin
// (scheme, host and port) of VITE_API_BASE_URL. The path must be /v1 or /v1/: the proxy would drop any other prefix,
// and scripts/generate-openapi-validation-schemas.mjs takes the path as the prefix of the schema keys.
const getProxyTarget = (apiBaseUrl: string | undefined): string => {
  const value = apiBaseUrl?.trim() || defaultApiBaseUrl
  const invalid = (rule: string): Error =>
    new Error(`VITE_API_BASE_URL ${rule}, e.g. ${defaultApiBaseUrl}; got "${redactCredentials(value)}"`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalid('must be an http(s) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalid('must be an http(s) URL')
  }
  if (url.username || url.password) {
    // The proxy would drop them, and VITE_ variables are readable in the browser.
    throw invalid('must not contain credentials')
  }
  if (url.pathname !== '/v1' && url.pathname !== '/v1/') {
    throw invalid('must have the path /v1')
  }
  return url.origin
}

const resolveProxyTarget = (env: Record<string, string>): string => {
  try {
    return getProxyTarget(env.VITE_API_BASE_URL)
  } catch (error) {
    // With every endpoint mocked the proxy gets only what MSW lets through, so a bad value must not
    // stop mocks-mode dev, the mocked e2e suite or Storybook.
    if ((env.VITE_API_STRATEGY || 'mocks') !== 'mocks' || !(error instanceof Error)) {
      throw error
    }
    console.warn(`${error.message}. Proxying to ${defaultProxyTarget}, because VITE_API_STRATEGY is "mocks".`)
    return defaultProxyTarget
  }
}

const createProxyOptions = (target: string): ProxyOptions => ({
  target,
  changeOrigin: true,
  headers: { [proxyLoopHeader]: proxyLoopToken },
  bypass: (req) => {
    if (req.headers[proxyLoopHeader] === proxyLoopToken) {
      throw new Error(
        `VITE_API_BASE_URL points at this server (${target}), so ${req.url} would be proxied in a loop. ` +
          'Set it to the URL of the backend.'
      )
    }
  },
})

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // Only the dev and preview servers ('serve') use the proxy, so a build never fails on this value.
  const proxyTarget = command === 'serve' ? resolveProxyTarget(loadEnv(mode, __dirname, 'VITE_')) : undefined
  const proxy = proxyTarget
    ? { '/v1': createProxyOptions(proxyTarget), '/system/': createProxyOptions(proxyTarget) }
    : undefined

  return {
    define: {
      __BUILD_VERSION__: JSON.stringify(buildMetadata.version),
      __BUILD_COMMIT__: JSON.stringify(buildMetadata.commit),
      __BUILD_BRANCH__: JSON.stringify(buildMetadata.branch),
      __BUILD_TIME__: JSON.stringify(buildMetadata.time),
    },
    plugins: [
      react(),
      i18nTypesPlugin(),
      {
        // scripts/ci/wait-for-live-target.mjs reads the deployed commit from the page.
        name: 'build-commit-meta',
        transformIndexHtml: () => [
          { tag: 'meta', attrs: { name: 'zenbpm-build-commit', content: buildMetadata.commit }, injectTo: 'head' },
        ],
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@base': path.resolve(__dirname, './src/base'),
        '@components': path.resolve(__dirname, './src/components'),
        '@pages': path.resolve(__dirname, './src/pages'),
      },
    },
    server: {
      port: 3000,
      proxy,
    },
  }
})
