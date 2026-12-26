import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareImages } from '../score/pixels.mjs'
import { readJson } from '../shared/evidence.mjs'

const fixtures = join(import.meta.dirname, 'acceptance-fixtures')

function createWorkspace(t) {
	const directory = mkdtempSync(join(import.meta.dirname, 'browser-'))
	t.after(() => rmSync(directory, { recursive: true }))
	return directory
}

function runBrowserTests(config, environment, output, expected) {
	const file = join(import.meta.dirname, '..', `vitest.${config}.config.mjs`)
	const result = spawnSync('pnpm', ['exec', 'vitest', 'run', '--config', file,
		'--reporter=json', '--outputFile', output], {
		cwd: process.env.VRT_PROJECT,
		env: { ...process.env, ...environment },
		encoding: 'utf8'
	})
	if (result.error) throw result.error

	const log = result.stdout + result.stderr
	assert.equal(result.status, expected.includes('failed') ? 1 : 0, log)
	assert.ok(existsSync(output), log)
	const { testResults } = readJson(output)
	const tests = testResults.flatMap(file => file.assertionResults)
	assert.deepEqual(tests.map(test => test.status), expected, log + JSON.stringify(testResults))
	return tests.at(-1).failureMessages.join('\n')
}

export function checkMatcher(t) {
	const directory = createWorkspace(t)
	for (const extension of ['png', 'json']) {
		copyFileSync(join(fixtures, 'reference.' + extension), join(directory, 'same.' + extension))
	}
	const runPilot = (name, image, status) => runBrowserTests('matcher', {
		VRT_REFERENCE: join(fixtures, 'reference.png'),
		VRT_ACTUAL: image,
		VRT_MATCHER_OUT: join(directory, name)
	}, join(directory, name + '-result.json'), [status])
	runPilot('match', join(directory, 'same.png'), 'passed')
	const error = runPilot('change', join(fixtures, 'actual.png'), 'failed')
	assert.match(error, /\b1 pixels?\b.*differ/)
}

export async function checkReview(t) {
	const directory = createWorkspace(t)
	const report = join(directory, 'report.json')
	const pairs = []
	for (const key of ['reference', 'actual']) {
		const image = await compareImages(
			join(fixtures, 'reference.png'), join(fixtures, key + '.png'), join(directory, key + '-diff.png')
		)
		pairs.push({ key, ...image, passed: image.differing === 0 })
	}
	writeFileSync(report, JSON.stringify({ proofVersion: 3, pairs, uncovered: [] }))
	const decisions = join(directory, 'accepted.json')
	writeFileSync(decisions, '{}')
	const error = runBrowserTests('compare', {
		VRT_REPORT: report, VRT_ACCEPTED: decisions, VRT_REVIEW_KEYS: undefined
	}, join(directory, 'result.json'), ['passed', 'failed'])
	assert.match(error, /within threshold, 1 px/)
}
