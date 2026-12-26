import {
	errorLine,
	printDiagnostic,
	protectCli,
	redactText,
	writeDiagnostic
} from './shared/redaction.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import {
	captureInputsHash,
	captureStem,
	caseKey,
	checkPngWidth,
	digest,
	readJson,
	readVerifiedPng,
	verifiedAccess,
	verifiedCaptureInputs
} from './shared/evidence.mjs'
import { identifyStoryHarness } from './plan/tree-identity.mjs'
import { entryMapStyle, ownerPairProblem } from './capture/capture-page.mjs'
import { acceptablePairNotes } from './score/capture-notes.mjs'
import { applyReviewResults, reviewPassed } from './review/review-result.mjs'
import { reviewCategories } from './review/acceptance.mjs'
import { acceptedPairs, componentCoverage } from './review/coverage.mjs'
import { harnessName } from './score/harness.mjs'
import { compareImages, decodeRgba, isBlankPng } from './score/pixels.mjs'

const decimal = /^\d+(\.\d+)?$/
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const sha256 = /^[a-f0-9]{64}$/

protectCli(import.meta.main)

export { readJson }

const pinnedMismatch = 'Pinned GIF capture pixels differ'
const originalMismatch = 'Original capture pixels differ'

export function isPixelFailure({ passed, differing, reason }) {
	return (
		!passed &&
		differing > 0 &&
		(!reason || reason === pinnedMismatch || reason === originalMismatch)
	)
}

export async function pinnedPixelProblem(base, candidate, name = 'main') {
	const images = await Promise.all([base, candidate].map((side) => decodeRgba(side.bytes)))
	const pixel = ({ info, data }, x, y) =>
		x < info.width && y < info.height ? data.readUInt32LE(4 * (y * info.width + x)) : undefined
	for (const side of [base, candidate]) {
		const shot = side.record.shotGeometry[name]
		const documentSpace = shot.clipSpace !== 'viewport'
		const origin = (shot.clipSpace === 'element' ? shot.targetDocumentRect : shot.clip) ?? {
			x: 0,
			y: 0
		}
		const offsetX = (documentSpace ? shot.window.scrollX : 0) - origin.x
		const offsetY = (documentSpace ? shot.window.scrollY : 0) - origin.y
		for (const { bounds } of shot.gifPins) {
			const x = bounds.x + offsetX
			const y = bounds.y + offsetY
			const right = Math.min(
				Math.max(...images.map((image) => image.info.width)),
				Math.ceil(x + bounds.width)
			)
			const bottom = Math.min(
				Math.max(...images.map((image) => image.info.height)),
				Math.ceil(y + bounds.height)
			)
			for (let row = Math.max(0, Math.floor(y)); row < bottom; row++) {
				for (let col = Math.max(0, Math.floor(x)); col < right; col++) {
					if (pixel(images[0], col, row) !== pixel(images[1], col, row)) return pinnedMismatch
				}
			}
		}
	}
}

// A Storybook panel capture screenshots the manager page. Its sidebar lists the story index of each
// tree, so a story added or renamed on one side repaints the sidebar without touching the target.
export function managerSidebar(entry, base, candidate) {
	if (!entry.storyPanel) return []

	const edges = [base, candidate].map((record) => record.shotGeometry?.main?.targetDocumentRect?.x)
	if (!edges.every((edge) => Number.isFinite(edge) && edge > 0) || edges[0] !== edges[1]) return []

	return [
		{
			x: 0,
			y: 0,
			width: edges[0],
			height: Number.MAX_SAFE_INTEGER,
			reason: 'Storybook manager sidebar'
		}
	]
}

const tolerance = 0.5

// A story crop starts at the painted bounds of a centred root, so the root's own size moves the crop
// origin. The crop's pixels are the judge of that; the target must still sit at the same place inside its crop.
function storyTargetPositionProblem(sides) {
	const offsets = sides.map((side) => {
		const { unroundedDocumentOrigin: origin, targetDocumentRect: rect } =
			side.shotGeometry?.main ?? {}
		return { x: rect?.x - origin?.x, y: rect?.y - origin?.y }
	})
	if (
		['x', 'y'].some(
			(axis) =>
				!offsets.every((offset) => Number.isFinite(offset[axis])) ||
				Math.abs(offsets[0][axis] - offsets[1][axis]) > tolerance
		)
	) {
		return 'Missing or different target position inside the story crop'
	}
}

// A different box size is a layout difference that the pixel comparison reports. It matters here only
// when a pair would otherwise pass, for example inside an allowed threshold.
export function storyTargetSizeProblem(base, candidate, entry) {
	if (entry?.kind !== 'story') return

	const rects = [base, candidate].map((side) => side.shotGeometry?.main?.targetDocumentRect)
	if (
		['width', 'height'].some(
			(axis) =>
				!rects.every((rect) => Number.isFinite(rect?.[axis])) ||
				Math.abs(rects[0][axis] - rects[1][axis]) > tolerance
		)
	) {
		return 'Missing or different target box size'
	}
}

export function symmetricCaptureProblem(base, candidate, entry) {
	const sides = [base, candidate]
	for (const name of ['main', 'viewport', 'overlay']) {
		const pins = sides.map((side) => side.shotGeometry?.[name]?.gifPins)
		if (!isDeepStrictEqual(...pins)) return 'Different animated GIF pins or original source bytes'
		if (
			pins[0] !== undefined &&
			(!Array.isArray(pins[0]) ||
				pins[0].some(
					(pin) =>
						!sha256.test(pin?.sourceSha256) ||
						pin.frameIndex !== 0 ||
						pin.reason !== 'visible animated GIF'
				))
		) {
			return 'Invalid animated GIF pin evidence'
		}
	}
	const journals = sides.map((side) => side.ownerEvidence?.rewrites)
	if (!journals.every(Array.isArray) || !isDeepStrictEqual(...journals)) {
		return 'Missing or different capture rewrites'
	}
	if (
		!isDeepStrictEqual(
			base.shotGeometry?.main?.stickyUnderlays,
			candidate.shotGeometry?.main?.stickyUnderlays
		)
	) {
		return 'Different native sticky underlays'
	}
	if (entry?.kind === 'story') {
		const problem = storyTargetPositionProblem(sides)
		if (problem) return problem
	} else {
		const origins = sides.map((side) => side.shotGeometry?.main?.unroundedDocumentOrigin)
		if (
			['x', 'y'].some(
				(axis) =>
					!origins.every((origin) => Number.isFinite(origin?.[axis])) ||
					Math.abs(origins[0][axis] - origins[1][axis]) > tolerance
			)
		) {
			return 'Missing or different crop origin'
		}
	}
	const viewports = sides.map((side) => side.shotGeometry?.viewport)
	if (
		!viewports.every(
			(view) =>
				Number.isFinite(view?.innerHeight) &&
				Number.isFinite(view?.innerWidth) &&
				Number.isFinite(view.window?.scrollX) &&
				Number.isFinite(view.window?.scrollY)
		) ||
		viewports[0].innerHeight !== viewports[1].innerHeight ||
		viewports[0].innerWidth !== viewports[1].innerWidth ||
		!isDeepStrictEqual(viewports[0].window, viewports[1].window)
	) {
		return 'Different or missing scheduled viewport geometry'
	}
	if (base.shotGeometry.main.innerHeight !== candidate.shotGeometry.main.innerHeight) {
		return 'Different rewritten viewport height'
	}
}

export function readThreshold(value = 100, allowThreshold = false) {
	assert(
		decimal.test(value) && Number(value) > 0 && Number(value) <= 100,
		'threshold must be in (0, 100]'
	)
	assert(
		Number(value) === 100 || allowThreshold === true,
		'threshold below 100 requires --allow-threshold'
	)
	return Number(value)
}

export function indexCaptures(directories) {
	const selected = new Map()
	for (const directory of directories) {
		const keys = readJson(join(directory, 'selected.json'))
		assert(
			Array.isArray(keys) && keys.every((key) => typeof key === 'string' && caseKey.test(key)),
			'invalid capture selection'
		)
		assert(new Set(keys).size === keys.length, 'duplicate capture key in ' + directory)
		for (const key of keys) {
			if (!selected.has(key)) selected.set(key, directory)
		}
	}
	return selected
}

function readRecord(selected, key, phase) {
	const directory = selected.get(key)
	assert(directory, 'capture missing')
	const stem = captureStem(key, phase)
	return readJson(join(directory, stem + '.json'))
}

export function readCapture(
	selected,
	entry,
	phase = 'final',
	record = readRecord(selected, entry.key, phase)
) {
	const { key } = entry
	const directory = selected.get(key)
	assert(directory, 'capture missing')
	const identity = readJson(join(directory, 'tree.json'))
	const run = readJson(join(directory, 'run.json'))
	for (const field of ['revision', 'index', 'workingDiff'])
		assert(objectId.test(identity[field]), 'Missing Git identity: ' + field)
	const stem = captureStem(key, phase)

	assert.equal(record.phase ?? 'final', phase, 'Wrong capture phase')
	assert(record.ok === true, record.error || 'capture failed')
	assert.deepEqual(
		record.capturedPhase,
		entry.captureAt,
		'Missing or different asserted story phase'
	)
	if (entry.captureAt) {
		assert(phase === 'final' && record.lifecycle === 'success', 'Incomplete asserted story play')
		assert(verifiedCaptureInputs(record), 'Unverified asserted story inputs')
	}
	assert.equal(record.mode, 'replay', 'Score captures made with fixture replay')
	assert.equal(record.key, key, 'Capture sidecar belongs to a different case')
	assert(sha256.test(record.treeHash), 'invalid capture tree hash')
	assert(
		Array.isArray(record.scopes) && record.scopes.every((scope) => typeof scope === 'string'),
		'invalid scope sidecar'
	)
	assert.equal(record.treeHash, digest(JSON.stringify(identity)), 'Capture tree identity differs')
	assert.equal(run.treeHash, record.treeHash, 'Run did not finish on the recorded tree')
	if (entry.kind === 'story') {
		const tree = identity.kind === 'candidate' ? process.env.VRT_PROJECT : process.env.VRT_BASE
		const pinned = identifyStoryHarness(join(tree, '.storybook'), tree)
		assert.deepEqual(run.storyHarness, pinned, 'Run Storybook harness differs from pin')
		assert.deepEqual(record.storyHarness, pinned, 'Case Storybook harness differs from pin')
	}
	if (entry.path) {
		assert.equal(record.mapExclusion, digest(entryMapStyle(entry)), 'Missing map exclusion')
	}
	const path = realpathSync(join(directory, stem + '.png'))
	const bytes = readVerifiedPng(path, record.pngHash)
	assert(record.widthCheck, 'Missing PNG width check')
	if (entry.clip) assert(record.widthCheck.clip, 'Missing clip geometry')

	const contentWidth = entry.clip ? undefined : record.widthCheck.contentWidth
	assert.deepEqual(
		record.widthCheck,
		checkPngWidth(
			bytes,
			entry.width,
			contentWidth,
			entry.clip ? record.widthCheck.clip : undefined
		),
		'PNG width evidence differs'
	)
	return { kind: identity.kind, baseOverrides: identity.baseOverrides, record, path, bytes }
}

function addWitnesses(targets, witnesses, oneSided, key, baseScopes, candidateScopes) {
	for (const target of targets) {
		const base =
			target.baseExists !== false && target.baseScopes.some((scope) => baseScopes.has(scope))
		const candidate =
			target.candidateExists !== false &&
			target.candidateScopes.some((scope) => candidateScopes.has(scope))
		if (base !== candidate) oneSided[target.file].push({ key, side: base ? 'base' : 'candidate' })
		if (
			(base || candidate) &&
			(base || target.baseExists === false) &&
			(candidate ||
				target.candidateExists === false ||
				(base && target.candidateHasStyle === false))
		) {
			witnesses[target.file].push(key)
		}
	}
}

export async function score(
	plan,
	targets,
	bases,
	candidates,
	output,
	threshold = 100,
	control = false,
	scoringSupplements = false,
	allowThreshold = false
) {
	threshold = readThreshold(threshold, allowThreshold)
	assert(plan.length && targets.length, 'plan and target inventory must be nonempty')
	assert(new Set(plan.map((entry) => entry.key)).size === plan.length, 'duplicate case key')
	assert(new Set(targets.map((target) => target.file)).size === targets.length, 'duplicate target')
	for (const { file, baseScopes, candidateScopes } of targets) {
		assert(
			typeof file === 'string' && file.length && [baseScopes, candidateScopes].every(Array.isArray),
			'invalid target'
		)
	}
	for (const { key } of plan) assert(caseKey.test(key), 'invalid case key')

	bases = bases.map((path) => realpathSync(path))
	candidates = candidates.map((path) => realpathSync(path))
	assert(
		!bases.some((path) => candidates.includes(path)),
		'base and candidate captures must be independent'
	)
	const baseOverrides = {}
	const expected = Object.fromEntries(
		['base', 'candidate'].map((side) => {
			const file = control
				? join(bases[0], 'tree.json')
				: process.env['VRT_' + side.toUpperCase() + '_IDENTITY']
			assert(file, 'Pin the expected ' + side + ' identity JSON')
			const identity = readJson(file)
			const hash = digest(JSON.stringify(identity))
			if (side === 'base' && identity.baseOverrides?.length) {
				baseOverrides[hash] = identity.baseOverrides
			}
			return [side, hash]
		})
	)
	const exclusions = targets
		.filter((target) => Object.hasOwn(target, 'exclusion'))
		.map(({ file, exclusion }) => {
			assert(typeof exclusion === 'string' && exclusion.trim(), 'Missing exclusion reason: ' + file)
			return { file, reason: exclusion }
		})
	targets = targets.filter((target) => !Object.hasOwn(target, 'exclusion'))
	assert(targets.length, 'Every target was excluded')
	const baseIndex = indexCaptures(bases)
	const candidateIndex = indexCaptures(candidates)
	const supplements = scoringSupplements ? [] : plan.filter((entry) => entry.supplementOf)
	if (!scoringSupplements) plan = plan.filter((entry) => !entry.supplementOf)

	const destination = resolve(output)
	mkdirSync(destination)
	mkdirSync(join(destination, 'diff'))
	const witnesses = Object.fromEntries(targets.map((target) => [target.file, []]))
	const oneSided = Object.fromEntries(targets.map((target) => [target.file, []]))
	const attributions = Object.fromEntries(targets.map((target) => [target.file, []]))
	const decisions = acceptedPairs({})
	const pairs = []
	for (const entry of plan) {
		const { key } = entry
		for (const file of new Set([entry.component, entry.source])) attributions[file]?.push(key)
		const expectedBase = entry.baseIdentity ?? expected.base
		let final
		let ownerEvidence
		let notes
		let svelteKitPayload
		try {
			for (const phase of ['final', 'initial']) {
				const baseRecord = readRecord(baseIndex, key, phase)
				const candidateRecord = readRecord(candidateIndex, key, phase)
				ownerEvidence = { base: baseRecord.ownerEvidence, candidate: candidateRecord.ownerEvidence }
				notes = { base: baseRecord.notes, candidate: candidateRecord.notes }
				svelteKitPayload =
					baseRecord.svelteKitPayload || candidateRecord.svelteKitPayload
						? { base: baseRecord.svelteKitPayload, candidate: candidateRecord.svelteKitPayload }
						: undefined
				const base = readCapture(baseIndex, entry, phase, baseRecord)
				assert.equal(base.record.treeHash, expectedBase, 'base identity differs from scoring pin')
				if (base.baseOverrides?.length) baseOverrides[expectedBase] = base.baseOverrides

				const candidate = readCapture(candidateIndex, entry, phase, candidateRecord)
				assert.equal(
					candidate.record.treeHash,
					expected.candidate,
					'candidate identity differs from scoring pin'
				)
				assert(
					control || !(base.record.controlSource || candidate.record.controlSource),
					'Synthetic control in migration score'
				)
				assert(['base', 'base-copy'].includes(base.kind), 'Expected a base capture')
				assert(
					control ? candidate.kind === base.kind : candidate.kind === 'candidate',
					'Incorrect capture role'
				)
				assert.notEqual(base.path, candidate.path, 'same screenshot on both sides')
				const caseHash = digest(JSON.stringify(entry))
				assert(
					base.record.caseHash === caseHash && candidate.record.caseHash === caseHash,
					'capture plan differs'
				)
				assert(
					sha256.test(base.record.inputsHash) &&
						base.record.inputsHash === candidate.record.inputsHash,
					'capture inputs differ'
				)
				assert(
					[base, candidate].every(({ record }) => verifiedAccess(entry, record)),
					'Missing effective grant or success-only page marker for protected route'
				)
				if (phase === 'initial') {
					for (const [index, { record }] of [base, candidate].entries()) {
						const previous = final.records[index]
						for (const sidecar of [previous, record]) {
							const { setupHash, fixtureHash } = sidecar
							assert.equal(
								sidecar.inputsHash,
								captureInputsHash({ setupHash, fixtureHash }),
								'Phase fixture inputs differ from recorded digest'
							)
						}
						assert(
							record.lifecycle === 'success' &&
								record.finalInputsHash === previous.inputsHash &&
								sha256.test(record.setupHash) &&
								record.setupHash === previous.setupHash &&
								record.setupHash === base.record.setupHash &&
								sha256.test(record.fixtureHash) &&
								record.fixtureHash === base.record.fixtureHash,
							'Render-only lifecycle or inputs differ'
						)
					}
				}
				if (entry.requireServedBuild && !control) {
					assert(
						candidate.record.ownerEvidence?.servedBuild?.served?.length,
						'Missing served build evidence'
					)
				}
				const result = await compareImages(
					base.path,
					candidate.path,
					join(destination, 'diff', captureStem(key, phase) + '.png'),
					base.bytes,
					candidate.bytes,
					[base.record.contentBox, candidate.record.contentBox]
				)
				const records = [base.record, candidate.record]
				const hasState = records.every((record) => typeof record.state === 'string')
				const sameState = hasState && base.record.state === candidate.record.state
				const companions = {}
				let companionPinProblem
				for (const name of ['viewport', 'overlay']) {
					const hashes = [ownerEvidence.base, ownerEvidence.candidate].map(
						(side) => side?.[name + 'Hash']
					)
					if (!hashes.some(Boolean) && name !== 'viewport') continue

					assert(
						hashes.every((hash) => sha256.test(hash)),
						'Missing paired ' + name + ' evidence'
					)
					const paths = [base, candidate].map((side) =>
						side.path.replace(/\.png$/, '.' + name + '.png')
					)
					const images = paths.map((file, index) => readVerifiedPng(file, hashes[index]))
					const ignore =
						name === 'viewport' ? managerSidebar(entry, base.record, candidate.record) : []
					companions[name] = await compareImages(
						...paths,
						join(destination, 'diff', captureStem(key, phase) + '.' + name + '.png'),
						...images,
						undefined,
						ignore,
						name === 'viewport' ? records : undefined
					)
					if (ignore.length) companions[name].ignored = ignore
					if (companions[name].differing && base.record.shotGeometry?.[name]?.gifPins?.length) {
						const sides = [base, candidate].map((side, i) => ({
							record: side.record,
							bytes: images[i]
						}))
						companionPinProblem ??= await pinnedPixelProblem(...sides, name)
					}
				}
				const masks = entry.kind === 'story' ? entry.masks : undefined
				const clean = acceptablePairNotes(
					base.record.notes,
					candidate.record.notes,
					result.differing,
					masks,
					result.blank,
					{ records, companions }
				)
				const comparable = ({
					initialSkeletonTimes,
					loadersBefore,
					loadersAfter,
					servedBuild,
					viewport,
					viewportHash,
					overlayHash,
					...observations
				} = {}) => observations
				const mainPins = base.record.shotGeometry?.main?.gifPins?.length
				const ownerProblem =
					(!hasState ? 'Missing target state' : undefined) ??
					(!sameState ? 'Different or unknown target state' : undefined) ??
					symmetricCaptureProblem(base.record, candidate.record, entry)
				const captureProblem =
					(!clean || result.cropped ? 'Capture problem noted or evidence missing' : undefined) ??
					companionPinProblem ??
					(result.differing && mainPins ? await pinnedPixelProblem(base, candidate) : undefined) ??
					ownerPairProblem(
						entry,
						ownerEvidence.base,
						ownerEvidence.candidate,
						result.differing,
						phase,
						comparable
					)
				const pixelProblem =
					result.differing && mainPins
						? originalMismatch
						: Object.values(companions).some((image) => image.differing > 0)
							? 'Companion capture pixels differ'
							: undefined
				if (
					entry.kind === 'story' &&
					!entry.captureAt &&
					result.blank &&
					sameState &&
					result.differing === 0 &&
					!pixelProblem &&
					!ownerProblem &&
					!companions.overlay?.blank &&
					!captureProblem &&
					records.every((record) => record.phase === 'final' && record.lifecycle === 'success') &&
					base.record.fixtureHash === candidate.record.fixtureHash &&
					sha256.test(base.record.fixtureHash)
				) {
					final = { evidence: { ...result, notes, companions }, records }
					continue
				}
				const blankCompanion = Object.values(companions).some((image) => image.blank)
				const reason =
					ownerProblem ??
					(blankCompanion ? 'Blank companion capture' : undefined) ??
					captureProblem ??
					(result.blank
						? 'Blank content box'
						: pixelProblem) ??
					(result.differing === 0 || result.percent >= threshold
						? storyTargetSizeProblem(base.record, candidate.record, entry)
						: undefined)
				const passed =
					!reason && (threshold === 100 ? result.differing === 0 : result.percent >= threshold)
				pairs.push({
					key,
					...result,
					blank: result.blank || blankCompanion,
					companions,
					ownerEvidence,
					notes,
					...(masks?.length && { masks }),
					svelteKitPayload,
					phase,
					final: final?.evidence,
					reason,
					passed,
					group:
						reason ??
						(result.differing === 0
							? 'Identical pixels'
							: result.percent >= threshold
								? 'Nonzero pixel differences within threshold'
								: 'Below accuracy threshold'),
					baseTree: base.record.treeHash,
					candidateTree: candidate.record.treeHash
				})
				const pair = pairs.at(-1)
				if (
					reason &&
					reason !== pixelProblem &&
					!reviewPassed(pair, reviewCategories([pair], decisions)[key], allowThreshold)
				) break

				addWitnesses(
					targets,
					witnesses,
					oneSided,
					key,
					new Set(base.record.scopes),
					new Set(candidate.record.scopes)
				)
				break
			}
		} catch (error) {
			const attachments = []
			const blankChecks = []
			for (const [side, index] of [
				['base', baseIndex],
				['candidate', candidateIndex]
			]) {
				const directory = index.get(key)
				if (!directory) continue

				for (const suffix of final
					? ['', '.initial', '.viewport', '.overlay', '.initial.viewport', '.initial.overlay']
					: ['', '.viewport', '.overlay']) {
					const path = join(directory, key + suffix + '.png')
					let bytes
					try {
						bytes = readFileSync(path)
					} catch {
						continue
					}
					attachments.push({
						name: side + suffix,
						path,
						hash: digest(bytes),
						contentType: 'image/png'
					})
					blankChecks.push(isBlankPng(bytes).catch(() => undefined))
				}
			}
			const diagnostics = attachments.map(({ path }) => path)
			const blanks = await Promise.all(blankChecks)
			pairs.push({
				notes,
				ownerEvidence,
				blank: blanks.includes(true) ? true : undefined,
				diagnostics,
				attachments,
				svelteKitPayload,
				final: final?.evidence,
				key,
				expectedBase,
				percent: 0,
				differing: null,
				passed: false,
				reason: errorLine(error.message)
			})
		}
	}

	const categories = reviewCategories(pairs, decisions)
	const uncovered = componentCoverage({ pairs, witnesses, attributions }, categories)
		.filter((row) => row.reason)
		.map((row) => row.component)
	const coverage = `covered ${targets.length - uncovered.length} of ${targets.length} components`
	for (const pair of pairs) {
		pair.message = `${pair.percent}% accuracy, ${pair.differing ?? 'unknown'} differing pixels, ${coverage}`
		if (pair.final?.blank) pair.message += ' (blank final, render-only phase evaluated)'
		if (pair.reason) pair.message += ' (' + pair.reason + ')'
		if (pair.diagnostics?.length) pair.message += '\n' + pair.diagnostics.join('\n')
	}
	const report = {
		proofVersion: 3,
		harness: harnessName(import.meta.dirname),
		threshold,
		expected,
		baseOverrides,
		attributions,
		coverage,
		witnesses,
		oneSided,
		exclusions,
		uncovered,
		pairs
	}
	applyReviewResults(report, categories, allowThreshold)
	if (supplements.length) {
		const supplemental = await score(
			supplements.map((entry) => ({ ...entry })),
			targets,
			bases,
			candidates,
			join(destination, 'supplements'),
			threshold,
			control,
			true,
			allowThreshold
		)
		report.supplements = supplemental.pairs
	}
	const saved = writeDiagnostic(join(destination, 'report.json'), report, { flag: 'wx' })
	printDiagnostic(
		process.stdout,
		`${report.passed} of ${pairs.length} pairs passed, ${coverage}, ${redactText(join(destination, 'report.json'))}\n`
	)
	return saved
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: { 'allow-threshold': { type: 'boolean' } }
	})
	const [plan, targets, bases, candidates, output, threshold] = positionals
	const allowThreshold = values['allow-threshold'] === true
	const accuracy = readThreshold(threshold, allowThreshold)
	assert(
		output && positionals.length <= 6,
		'score.mjs PLAN TARGETS BASES CANDIDATES OUT [threshold] [--allow-threshold]'
	)
	const report = await score(
		readJson(plan),
		readJson(targets),
		bases.split(','),
		candidates.split(','),
		output,
		accuracy,
		false,
		false,
		allowThreshold
	)
	if (
		report.passed < report.pairs.length ||
		report.supplements?.some((pair) => !pair.passed) ||
		report.uncovered.length
	) {
		process.exitCode = 1
	}
}
