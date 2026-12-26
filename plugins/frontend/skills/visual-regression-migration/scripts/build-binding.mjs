import { protectCli, writeDiagnostic } from './shared/redaction.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { digest } from './shared/evidence.mjs'
import { identifyTree } from './plan/tree-identity.mjs'

protectCli(import.meta.main)

const importTarget = /^(?:url\(\s*)?(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|((?:\\.|[^\s)\\])+))/i

export function stylesheetEvidence(css) {
	const require = createRequire(resolve(process.env.VRT_PROJECT ?? '.', 'package.json'))
	const parser = require(process.env.VRT_SCSS_PARSER || 'postcss-scss')
	const imports = []
	parser.parse(css).walkAtRules(/^import$/i, rule => {
		const [, double, single, bare] = rule.params.match(importTarget)
		imports.push(double ?? single ?? bare)
	})
	return { sha256: digest(css), imports }
}

export function buildBinding(tree, revision, output, manifest) {
	assert(!existsSync(output) && !existsSync(manifest), 'Use a new build directory and manifest')
	const before = identifyTree(tree, revision)
	assert.equal(before.kind, 'candidate')
	mkdirSync(output, { mode: 0o700 })
	execFileSync('pnpm', ['build-storybook', '--output-dir', output], { cwd: tree, stdio: 'ignore' })
	assert.deepEqual(identifyTree(tree, revision), before, 'Source changed during Storybook build')
	const assets = {}
	const walk = directory => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const file = join(directory, entry.name)
			if (entry.isDirectory()) walk(file)
			else {
				assert(entry.isFile(), 'Build output must contain regular files')
				assets['/' + relative(output,file).split(sep).map(encodeURIComponent).join('/')] = digest(readFileSync(file))
			}
		}
	}
	walk(output)
	assert(assets['/iframe.html'] && Object.keys(assets).some(file => file.endsWith('.css')), 'Incomplete Storybook build')
	const css = stylesheetEvidence(readFileSync(join(tree, 'src/styles/storybook.css'), 'utf8'))
	const preview = digest(readFileSync(join(tree, '.storybook/preview.ts')))
	writeDiagnostic(manifest, { revision, treeHash: digest(JSON.stringify(before)), preview,
		stylesheet: css.sha256, imports: css.imports, assets }, { flag: 'wx', mode: 0o600 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [revision, output, manifest] = process.argv.slice(2)
	assert(revision && output && manifest, 'build-binding.mjs CANDIDATE_REVISION NEW_OUTPUT NEW_MANIFEST')
	buildBinding(realpathSync('.'), revision, resolve(output), resolve(manifest))
}
