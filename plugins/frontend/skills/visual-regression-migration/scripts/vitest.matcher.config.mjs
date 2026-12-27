import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

import { readVerifiedPng, readJson } from './shared/evidence.mjs'

function pilotImage(path) {
	assert(path.endsWith('.png'), 'Expected captured PNG')
	const record = readJson(path.slice(0, -4) + '.json')
	return readVerifiedPng(path, record.pngHash)
}

export default defineConfig(() => {
	const root = import.meta.dirname
	const include = ['review/matcher.test.mjs']
	if (!process.env.VITEST) return { root, test: { include } }

	assert(process.env.VRT_REFERENCE, 'set VRT_REFERENCE to the reference PNG')
	assert(process.env.VRT_ACTUAL, 'set VRT_ACTUAL to the candidate PNG')
	assert(process.env.VRT_MATCHER_OUT, 'set VRT_MATCHER_OUT to the matcher output directory')
	const reference = realpathSync(process.env.VRT_REFERENCE)
	const actual = realpathSync(process.env.VRT_ACTUAL)
	assert(reference !== actual, 'Select independently captured images')
	const output = resolve(process.env.VRT_MATCHER_OUT)
	mkdirSync(output)
	const image = pilotImage(actual)
	const snapshot = join(output, 'reference.png')
	writeFileSync(snapshot, pilotImage(reference), { flag: 'wx', mode: 0o400 })

	return {
		root,
		cacheDir: join(output, 'cache'),
		plugins: [
			{
				name: 'protect-reference',
				configureVitest({ vitest }) {
					assert(
						vitest.config.update === 'none' &&
							vitest.config.snapshotOptions.updateSnapshot === 'none',
						'Snapshot updates disabled'
					)
				}
			}
		],
		test: {
			include,
			update: 'none',
			attachmentsDir: join(output, 'attachments'),
			provide: { candidateImage: 'data:image/png;base64,' + image.toString('base64') },
			browser: {
				enabled: true,
				headless: true,
				provider: playwright({ contextOptions: { deviceScaleFactor: 1 } }),
				instances: [{ browser: 'chromium' }],
				screenshotDirectory: join(output, 'screenshots'),
				expect: {
					toMatchScreenshot: {
						comparatorName: 'pixelmatch',
						comparatorOptions: { threshold: 0, includeAA: true, allowedMismatchedPixels: 0 },
						resolveScreenshotPath: () => snapshot,
						resolveDiffPath: ({ arg, ext }) => join(output, basename(arg) + ext)
					}
				}
			}
		}
	}
})
