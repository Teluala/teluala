# npm release tooling

The Publish workflow validates pull requests without npm publishing credentials.
For release tags, its prepare job builds, type-checks, tests, packs and validates
all seven packages, then saves the tarballs and manifest before publication.
The publish job downloads those exact files and runs in the npm environment.

Release tags must match all seven package versions and point to a commit on main.
Push only the reviewed release tag; merging a PR does not publish to npm.
Publication uses npm trusted publishing (OIDC) and no npm token. The publish job
alone has `id-token: write`; it installs npm 11.21.3 and checks for npm 11.21.0
or later (12.2.0 or later on npm 12), which OIDC needs to change dist-tags.

For local packaging verification after a full workspace build:

```sh
node scripts/release.mjs pack PATH_TO_EMPTY_ARTIFACT_DIRECTORY
node scripts/release.mjs verify PATH_TO_ARTIFACT_DIRECTORY
node --test scripts/release.test.mjs
```

The manifest records the source commit, seven package versions and SHA256/SHA512
hashes. The publish command uses explicit beta/public settings and provenance.
It preflights all registry lookups and only skips versions with matching
integrity and beta tags. Network and permission errors stop the release. After npm accepts a publish,
verification bypasses cached responses and waits up to ten minutes for the exact
version and beta tag to become visible. Integrity mismatches stop immediately.
After all seven packages are visible, the `latest` tag of each package is moved
to the release version where it differs, and the move is verified the same way.

If publication fails partway, use Re-run failed jobs for the publish job while
the original prepare artifacts are retained. Do not rerun all jobs to rebuild
tarballs, move the tag, or overwrite existing package versions. Download the
original artifacts for permanent release retention; workflow retention is 14
days. A workflow fix on main does not change the old tag's workflow: recovery
requiring a code change needs a separately reviewed recovery procedure.

No render smoke test is automated here. Confirm WebGPU rendering and optional
layers in a browser before tagging.

The release order is `teluala`, `@teluala/terrain`, `@teluala/raster`,
`@teluala/vector`, `@teluala/vector-presets`, `@teluala/render-primitives` and
`@teluala/gltf` (`scripts/packages.mjs`). Every package uses the same release version.
Configure a trusted publisher on npm for each of the seven
packages: organization `Teluala`, repository `teluala`, workflow `publish.yml`,
environment `npm`, direct `npm publish` allowed, and **Allow npm dist-tag**
selected (it is off by default). npm expires a new trusted publisher
configuration that has no successful publication within two days, so configure
it at the start of a release, shortly before pushing the tag.
