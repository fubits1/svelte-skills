import { createRequire } from 'node:module'

export function resolveScssParser() {
	return process.env.VRT_SCSS_PARSER || createRequire(import.meta.resolve('stylelint')).resolve('postcss-scss')
}

const insetLonghands = ['top', 'right', 'bottom', 'left']

function parse(css) {
	const declaration = new Map()
	for (const part of (css ?? '').split(';')) {
		const [name, ...rest] = part.split(':')
		if (!rest.length) continue

		const important = /!\s*important\s*$/.test(rest.join(':'))
		declaration.set(name.trim(), [
			rest
				.join(':')
				.replace(/!\s*important\s*$/, '')
				.trim(),
			important ? 'important' : ''
		])
	}
	return declaration
}

function serialize(declaration) {
	return [...declaration]
		.map(([name, [value, priority]]) => name + ': ' + value + (priority ? ' !important' : '') + ';')
		.join(' ')
}

// An element shaped like Blink's: the style attribute is a lazily serialized view of the inline
// declaration. A CSSOM write marks it dirty and getAttribute reads the serialization back. Blink
// does not reparse when setAttribute receives the raw string it still holds, so restoring through
// the attribute cannot undo a CSSOM write that left the raw string unchanged.
export function inlineStyleElement(css = null, extra = {}) {
	let raw = css
	let declaration = parse(css)
	let dirty = false
	const style = {
		get cssText() {
			return serialize(declaration)
		},
		set cssText(value) {
			declaration = parse(value)
			dirty = true
		},
		get length() {
			return declaration.size
		},
		getPropertyValue(name) {
			if (name === 'inset') {
				const values = insetLonghands.map((longhand) => declaration.get(longhand)?.[0])
				return values.every((value) => value && value === values[0]) ? values[0] : ''
			}
			return declaration.get(name)?.[0] ?? ''
		},
		getPropertyPriority: (name) => declaration.get(name === 'inset' ? 'top' : name)?.[1] ?? '',
		setProperty(name, value, priority = '') {
			for (const target of name === 'inset' ? insetLonghands : [name])
				declaration.set(target, [value, priority])
			dirty = true
		},
		removeProperty(name) {
			for (const target of name === 'inset' ? insetLonghands : [name]) declaration.delete(target)
			dirty = true
		}
	}
	return {
		style,
		hasStyleRule: (name) => declaration.has(name),
		getAttribute(attribute) {
			if (attribute !== 'style') return null
			if (dirty) {
				raw = serialize(declaration)
				dirty = false
			}
			return raw
		},
		setAttribute(attribute, value) {
			if (attribute !== 'style' || value === raw) return

			raw = value
			declaration = parse(value)
			dirty = false
		},
		removeAttribute(attribute) {
			if (attribute !== 'style') return

			raw = null
			declaration = new Map()
			dirty = false
		},
		...extra
	}
}
