// Run against the packed starter without credentials or a live deployment.
import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'

for (const [platform, extensions, uploadStatus = 200] of [
  ['ios', ['ipa']],
  ['macos', ['dmg']],
  ['android', ['apk']],
  ['ios', ['ipa'], 403],
]) {
  const uploaded = []
  const completed = []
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
        if (path === 'deployments/index:generateUploadUrls') {
          assert.deepEqual(args, [{ platform, includeBundle: extensions.includes('aab') }])
          return Response.json({
            status: 'success',
            value: extensions.map((extension) => ({
              fileId: `file_${extension}`,
              method: 'POST',
              extension,
              contentType: 'application/octet-stream; disposabl-upload=key123',
              disposition: `attachment; filename="sample.${extension}"`,
              url: `${origin}/${extension}?signature=private-signature`,
            })),
          })
        }
        if (path === 'deployments/index:completeUpload') {
          completed.push(args[0])
          return Response.json({ status: 'success', value: null })
        }
        throw new Error(`Unexpected mutation ${path}`)
      }
      const extension = pathname.slice(1)
      assert.equal(request.method, 'POST')
      assert.equal(auth, null)
      assert.equal(request.headers.get('content-type'), 'application/octet-stream; disposabl-upload=key123')
      assert.equal(await request.text(), `build-${extension}`)
      uploaded.push(extension)
      return uploadStatus === 200
        ? Response.json({ storageId: `storage_${extension}` }, { status: 200 })
        : new Response(null, { status: uploadStatus })
    },
  })

  const artifacts = 'apps/app/artifacts'
  mkdirSync(artifacts)
  try {
    for (const extension of extensions)
      await Bun.write(`${artifacts}/app.${extension}`, `build-${extension}`)
    const command = [process.execPath, '.github/scripts/upload-native.mjs', platform, server.url.origin]
    const job = Bun.spawn(command, {
      env: {
        PATH: process.env.PATH,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url.origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'job-token',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const output = (await job.stdout.text()) + (await job.stderr.text())
    assert.equal(await job.exited, uploadStatus === 200 ? 0 : 1, output)
    if (uploadStatus === 403) assert.match(output, /Storage upload failed for ipa \(403\)/)
    assert.doesNotMatch(output, /private-signature|job-token|identity-token/)
    assert.deepEqual(uploaded, extensions)
    if (uploadStatus === 200) {
      assert.deepEqual(
        completed,
        extensions.map((ext) => ({ fileId: `file_${ext}`, storageId: `storage_${ext}` })),
      )
    }
  } finally {
    server.stop(true)
    rmSync(artifacts, { recursive: true })
  }
}
