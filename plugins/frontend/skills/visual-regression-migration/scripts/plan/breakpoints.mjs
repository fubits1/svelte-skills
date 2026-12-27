import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseComponentStyle } from '../inventory.mjs'

const stylesheet = /\.(?:svelte|css|scss|pcss|postcss)$/i
const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm
const queryRule = /^(media|container)$/i
const length = String.raw`(\d*\.?\d+)(px|em|rem)`
const axis = '(?:width|inline-size)'
const range = new RegExp(
	'^(?:' + length + '(<=|>=|<|>|=))?' + axis + '(?:(<=|>=|<|>|=)' + length + ')?$'
)
const legacy = /^(?:(min|max)-)?(width|inline-size):/
const groups = /\(([^()]*)\)/g
const containerName = /^(?!not\b)[\w-]+\s+(?=\()/i
const modifier = /^not\s+(?=screen\b|all\b|print\b)/
const whitespace = /\s+/g
const disjunction = /\s+or\s+/
const conjunction = /\s+and\s+/
const qualifier = /^(?:not|only)\s+/
const operators = {
	'<': (a, b) => a < b,
	'<=': (a, b) => a <= b,
	'>': (a, b) => a > b,
	'>=': (a, b) => a >= b,
	'=': (a, b) => a === b
}

function matches(query, width, medium, em, rem) {
	const pixels = (value, unit) => Number(value) * { px: 1, em, rem }[unit]
	function boolean(expression) {
		function term(part) {
			const value = part.trim()
			const token = value.replace(qualifier, '')
			assert(
				['true', 'false', 'all', 'screen', 'print'].includes(token),
				'Unresolved media condition: ' + query
			)
			return (token === 'true' || token === 'all' || token === medium) !== /^not\s/.test(value)
		}
		return expression
			.trim()
			.split(disjunction)
			.map((branch) => branch.split(conjunction).map(term).every(Boolean))
			.some(Boolean)
	}
	function group(_, condition) {
		const normalized = condition
			.replace(whitespace, '')
			.replace(legacy, (_, bound, name) => name + ({ min: '>=', max: '<=' }[bound] ?? '='))
		const parts = range.exec(normalized)
		if (!parts || !(parts[3] || parts[4])) return String(boolean(condition))

		const [, left, lu, before, after, right, ru] = parts
		return String(
			(!before || operators[before](pixels(left, lu), width)) &&
				(!after || operators[after](width, pixels(right, ru)))
		)
	}
	let expression = query.toLowerCase()
	while (groups.test(expression)) expression = expression.replace(groups, group)
	return expression
		.split(',')
		.map((branch) => {
			const value = branch.trim()
			return boolean(value.replace(modifier, '')) !== modifier.test(value)
		})
		.some(Boolean)
}

function files(root, inputs) {
	const result = new Set()
	for (const input of inputs) {
		if (stylesheet.test(input) && existsSync(path.join(root, input))) result.add(input)

		for (const file of globSync(path.join(input, '**/*.{svelte,css,scss,pcss,postcss}'), {
			cwd: root,
			exclude: ['**/node_modules/**', '**/.svelte-kit/**', '**/build/**', '**/.git/**']
		}))
			result.add(file)
	}
	return result
}

async function styleBlocks(tree, file, source) {
	if (!source) return []

	// PostCSS needs the raw SCSS and Git line numbers even when preprocessing moves the style tag.
	const blocks = []
	const marked = source.replace(
		/(<style\b[^>]*>)([\s\S]*?)(?=<\/style\s*>)/gi,
		(_, tag, body, index) => {
			const offset = source.slice(0, index + tag.length).split('\n').length - 1
			blocks.push([body, offset])
			return tag.slice(0, -1) + ' data-vrt-block=' + blocks.length + '>' + body
		}
	)
	const css = await parseComponentStyle(tree, file, marked, { loose: true })
	if (!css) return []

	const marker = css.attributes.find((attribute) => attribute.name === 'data-vrt-block')
	const block = blocks[Number(marker?.value[0].data) - 1]
	assert(block, 'Cannot locate original style block in ' + file)
	return [block]
}

export async function changedQueries(base, candidate, inputs) {
	const require = createRequire(path.resolve(candidate, 'package.json'))
	const parser = require(process.env.VRT_SCSS_PARSER || 'postcss-scss')
	const found = []
	for (const file of new Set([...files(base, inputs), ...files(candidate, inputs)])) {
		const paths = [base, candidate]
			.map((root) => path.join(root, file))
			.map((name) => (existsSync(name) ? name : '/dev/null'))
		const sources = paths.map((name) => readFileSync(name, 'utf8'))
		if (sources[0] === sources[1]) continue

		const diff = spawnSync(
			'git',
			['diff', '--no-index', '--no-color', '--no-ext-diff', '--unified=0', '--', ...paths],
			{ encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 }
		)
		assert.equal(diff.status, 1, 'Cannot diff ' + file + ': ' + (diff.error ?? diff.stderr))
		const ranges = [...diff.stdout.matchAll(hunk)]
		for (const [side, source] of sources.entries()) {
			const changed = ranges.map((match) => [
				Number(match[1 + side * 2]),
				Number(match[2 + side * 2] ?? 1)
			])
			const blocks = file.endsWith('.svelte')
				? await styleBlocks(side === 0 ? base : candidate, file, source)
				: [[source, 0]]
			for (const [css, offset] of blocks) {
				const hit = (start, end) =>
					changed.some(
						([line, count]) => count && line <= end + offset && line + count > start + offset
					)
				parser.parse(css, { from: file }).walkAtRules(queryRule, (rule) => {
					let touched = hit(rule.source.start.line, rule.source.end.line)
					for (
						let ancestor = rule.parent;
						!touched && ancestor?.source && ancestor.type !== 'root';
						ancestor = ancestor.parent
					) {
						const first = ancestor.first
						const opening = first.source.start.line - first.raws.before.split('\n').length + 1
						touched = hit(ancestor.source.start.line, opening)
					}
					const media = []
					const containers = []
					for (let parent = rule.parent; parent; parent = parent.parent) {
						if (parent.type !== 'atrule') continue

						if (parent.name.toLowerCase() === 'media') media.unshift(parent.params)
						if (parent.name.toLowerCase() === 'container') containers.unshift(parent.params)
					}
					if (touched) {
						found.push({
							file,
							side: side === 0 ? 'base' : 'candidate',
							type: rule.name.toLowerCase(),
							query: rule.params,
							...(media.length && { media }),
							...(containers.length && { containers })
						})
					}
				})
			}
		}
	}
	return found
}

export function selectedWidths(widths) {
	assert(
		Array.isArray(widths) && widths.length &&
			widths.every((value) => Number.isSafeInteger(value) && value > 0),
		'Expected a nonempty list of positive integer widths in CSS pixels'
	)
	return [...new Set(widths)].sort((a, b) => a - b)
}

export function deriveWidths(entry, queries, settings) {
	const widths = selectedWidths(entry.widths)
	const uncovered = []
	const probes = new Map([['[]', []]])
	for (const rule of queries) {
		const { file, side, type, query } = rule
		const owners = settings.entriesByFile?.[file]
		if (owners && !owners.includes(entry.id)) continue

		const resolve = (value) =>
			settings[side]?.conditions?.[value] ?? settings.conditions?.[value] ?? value
		const rem = settings.fontSize ?? 16
		const media = [...(rule.media ?? [])]
		if (type === 'media') media.push(query)

		const conditions = [...(rule.containers ?? [])]
		if (type === 'container') conditions.push(query)

		const containers = new Map()
		for (const condition of conditions) {
			const resolved = resolve(condition)
			const name = resolved.match(containerName)?.[0].trim() ?? '*'
			const container = settings.containers?.[entry.id]?.[name]
			assert(container?.selector, 'Supply query container for ' + file + ': ' + condition)
			const sizes = containers.get(container.selector) ?? widths
			containers.set(container.selector, sizes.filter((width) =>
				matches(resolved.replace(containerName, ''), width, 'screen', container.fontSize ?? rem, rem)
			))
		}

		const mediaMatch = widths.some((width) =>
			(entry.print ? ['screen', 'print'] : ['screen']).some((medium) =>
				media
					.map((condition) => matches(resolve(condition), width, medium, rem, rem))
					.every(Boolean)
			)
		)
		const groups = [...containers]
		if (!mediaMatch || groups.some(([, sizes]) => !sizes.length)) {
			uncovered.push({ entry: entry.id, ...rule })
			continue
		}

		const count = Math.max(0, ...groups.map(([, sizes]) => sizes.length))
		for (let index = 0; index < count; index++) {
			const probe = groups.map(([selector, sizes]) => ({
				selector,
				width: sizes[index % sizes.length]
			}))
			probes.set(JSON.stringify(probe), probe)
		}
	}
	return { widths, probes: [...probes.values()], uncovered }
}
