export function assertNoInteriorOverlap(region) {
	const elements = [...document.querySelectorAll('*')]
	const styles = new Map(elements.map((element) => [element, getComputedStyle(element)]))

	/**
	 * A sticky element sitting at its flow position is ordinary content: extending the page can
	 * release a footer that was pinned to the native viewport edge. Only an element held away from
	 * that position by its inset counts as an overlay. Elements that cannot be probed stay overlays.
	 */
	const held = new Map()
	const heldAwayFromFlow = (element) => {
		if (held.has(element)) return held.get(element)

		const inline = element.style
		if (!inline?.setProperty || !element.getAttribute) {
			held.set(element, true)
			return true
		}

		const hadStyleAttribute = element.getAttribute('style') !== null
		const saved = ['inset', 'top', 'right', 'bottom', 'left'].map((name) => [
			name,
			inline.getPropertyValue(name),
			inline.getPropertyPriority(name)
		])
		const before = element.getBoundingClientRect()
		let flowRect
		try {
			inline.setProperty('inset', 'auto', 'important')
			flowRect = element.getBoundingClientRect()
		} finally {
			inline.removeProperty('inset')
			for (const [name, value, priority] of saved.slice(1)) {
				if (value === '') inline.removeProperty(name)
				else inline.setProperty(name, value, priority)
			}
			if (!hadStyleAttribute && !inline.length) element.removeAttribute('style')
		}
		if (
			saved.some(
				([name, value, priority]) =>
					inline.getPropertyValue(name) !== value || inline.getPropertyPriority(name) !== priority
			)
		) {
			throw new Error('Sticky flow probe left an inline rewrite: ' + element.localName)
		}

		const away = before.left !== flowRect.left || before.top !== flowRect.top
		held.set(element, away)
		return away
	}
	const positioned = (element) => {
		const position = styles.get(element).position
		return position === 'fixed' || (position === 'sticky' && heldAwayFromFlow(element))
	}
	const visible = (element) =>
		element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
	const right = region.x + region.width
	const bottom = region.y + region.height
	const overlays = elements
		.filter(positioned)
		.filter(visible)
		.map((element) => ({
			element,
			rect: element.getBoundingClientRect()
		}))
		.filter(({ rect }) => {
			if (!rect.width || !rect.height) return false
			if (
				rect.bottom <= region.y ||
				rect.top >= bottom ||
				rect.right <= region.x ||
				rect.left >= right
			)
				return false
			if (rect.top <= region.y + 0.5 || rect.bottom >= bottom - 0.5) return false

			// A full-width footer still touches both side edges when stranded halfway down the image.
			return rect.width >= rect.height || (rect.left > region.x + 0.5 && rect.right < right - 0.5)
		})
	if (!overlays.length) return

	const inFlow = (element) => {
		if (styles.get(element).position === 'absolute') return false

		for (let node = element; node; node = node.parentElement) {
			if (positioned(node)) return false
		}
		return true
	}
	const flow = elements
		.filter(inFlow)
		.filter(visible)
		.map((element) => ({
			element,
			rect: element.getBoundingClientRect()
		}))
	function* contentBoxes(overlay) {
		for (const box of flow) {
			if (!box.element.contains(overlay)) {
				yield box
				continue
			}

			for (const node of box.element.childNodes) {
				if (node.nodeType !== 3 || !node.textContent.trim()) continue

				const range = document.createRange()
				range.selectNodeContents(node)
				for (const rect of range.getClientRects()) yield { element: box.element, rect }
			}
		}
	}
	const witnesses = []
	for (const { element: overlay, rect } of overlays) {
		const native = region.nativeSticky?.get(overlay)
		const position = styles.get(overlay).position
		// The capture translates the root element. A top-layer element is laid out against the
		// viewport, so that translation never reaches it.
		const topLayer = position === 'fixed' && Boolean(overlay.matches?.(':modal, :popover-open'))
		const offset = topLayer
			? undefined
			: (document.__vrtCaptureOffset ?? region.nativeSticky?.captureOffset)
		const nativePosition =
			native?.storyPosition === position ||
			(position === 'sticky' && native?.sticky) ||
			(position === 'fixed' && native?.fixed)
		const atNativePosition =
			nativePosition &&
			!native.moved &&
			rect.left === native.x + (offset?.x ?? 0) &&
			rect.top === native.y + (offset?.y ?? 0) &&
			rect.width === native.width &&
			rect.height === native.height
		content: for (const { element, rect: other } of contentBoxes(overlay)) {
			const left = Math.max(region.x, rect.left, other.left)
			const top = Math.max(region.y, rect.top, other.top)
			const endX = Math.min(right, rect.right, other.right)
			const endY = Math.min(bottom, rect.bottom, other.bottom)
			if (endX <= left || endY <= top) continue

			for (const fx of [0.5, 0.01, 0.99]) {
				for (const fy of [0.5, 0.01, 0.99]) {
					const stack = document.elementsFromPoint(
						left + (endX - left) * fx,
						top + (endY - top) * fy
					)
					const cover = stack.findIndex((node) => overlay.contains(node))
					const under = stack.indexOf(element)
					// Pointer-transparent paint is absent from the hit stack. Fail closed on that ambiguity.
					const couldCover = cover >= 0 || styles.get(overlay).pointerEvents === 'none'
					const couldBeUnder = under >= 0 || styles.get(element).pointerEvents === 'none'
					if (couldCover && couldBeUnder && (cover < 0 || under < 0 || cover < under)) {
						if (atNativePosition) {
							const path = []
							for (let node = overlay; node.parentElement; node = node.parentElement) {
								let index = 1
								for (
									let sibling = node.previousElementSibling;
									sibling;
									sibling = sibling.previousElementSibling
								)
									index++
								path.unshift(':nth-child(' + index + ')')
							}
							const x = Math.max(region.x, Math.floor(rect.left))
							const y = Math.max(region.y, Math.floor(rect.top))
							witnesses.push({
								selector: [':root', ...path].join(' > '),
								clip: {
									x,
									y,
									width: Math.min(right, Math.ceil(rect.right)) - x,
									height: Math.min(bottom, Math.ceil(rect.bottom)) - y
								}
							})
							break content
						}
						const nativeRect = native && [native.x, native.y, native.width, native.height]
						throw new Error(
							'Interior overlap: ' +
								position +
								' ' +
								overlay.localName +
								' over ' +
								element.localName +
								' at y=' +
								Math.floor(top) +
								' native=' +
								(nativeRect || 'missing') +
								' observed=' +
								[rect.left, rect.top, rect.width, rect.height] +
								' offset=' +
								[offset?.x ?? 0, offset?.y ?? 0] +
								' moved=' +
								Boolean(native?.moved) +
								' overlay=' +
								(overlay.id ? '#' + overlay.id : '') +
								' class="' +
								String(overlay.getAttribute?.('class') ?? overlay.className ?? '') +
								'" height=' +
								rect.height
						)
					}
				}
			}
		}
	}
	return witnesses
}
