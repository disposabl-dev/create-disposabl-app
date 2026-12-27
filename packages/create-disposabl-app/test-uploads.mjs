// Run against the packed starter without credentials or a live deployment.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync } from 'node:fs'

for (const [platform, extensions, uploadStatus = 204] of [
  ['ios', ['ipa']],
  ['macos', ['dmg']],
  ['android', ['apk']],
  ['ios', ['ipa'], 403],
]) {
  const uploaded = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { origin, pathname, searchParams } = new URL(request.url)
      const auth = request.headers.get('authorization')
      if (pathname === '/oidc') {
        assert.equal(auth, 'Bearer job-token')
        assert.equal(searchParams.get('audience'), origin)
        return Response.json({ value: 'identity-token' })
      }
      if (pathname === '/api/mutation') {
        assert.equal(auth, 'Bearer identity-token')
        const { path, args } = await request.json()
        assert.equal(path, 'deployments/index:generateUploadUrls')
        assert.deepEqual(args, [{ platform, includeBundle: extensions.includes('aab') }])
        return Response.json({
          status: 'success',
          value: extensions.map((extension) => ({
            extension,
            contentType: 'application/octet-stream',
            disposition: `attachment; filename="sample.${extension}"`,
            url: `${origin}/${extension}?signature=private-signature`,
          })),
        })
      }
      const extension = pathname.slice(1)
      assert.equal(request.method, 'PUT')
      assert.equal(auth, null)
      assert.equal(request.headers.get('content-type'), 'application/octet-stream')
      assert.equal(
        request.headers.get('content-disposition'),
        `attachment; filename="sample.${extension}"`,
      )
      assert.equal(await request.text(), `build-${extension}`)
      uploaded.push(extension)
      return new Response(null, { status: uploadStatus })
    },
  })

  const artifacts = 'apps/app/artifacts'
  mkdirSync(artifacts)
  try {
    for (const extension of extensions)
      await Bun.write(`${artifacts}/app.${extension}`, `build-${extension}`)
    const bin = existsSync('./node_modules/.bin/disposabl-kit')
      ? ['./node_modules/.bin/disposabl-kit', 'upload-native', platform, server.url.origin]
      : [
          process.execPath,
          'packages/disposabl-kit/scripts/upload-native.ts',
          platform,
          server.url.origin,
        ]
    const job = Bun.spawn(bin, {
      env: {
        PATH: process.env.PATH,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url.origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'job-token',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const output = (await job.stdout.text()) + (await job.stderr.text())
    assert.equal(await job.exited, uploadStatus === 204 ? 0 : 1, output)
    if (uploadStatus === 403) assert.match(output, /Backblaze upload failed for ipa \(403\)/)
    assert.doesNotMatch(output, /private-signature|job-token|identity-token/)
    assert.deepEqual(uploaded, extensions)
  } finally {
    server.stop(true)
    rmSync(artifacts, { recursive: true })
  }
}
