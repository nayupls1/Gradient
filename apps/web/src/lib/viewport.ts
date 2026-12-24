import { createSignal, onSettled } from "solid-js"

/** Pixels rendered beyond each edge of the viewport, so fast scrolling does not show blanks. */
const OVERSCAN = 480

/**
 * The scroll position and height of a scrolling element, for windowing its
 * rows. Spread `ref` and `onScroll` on the element.
 */
export const createViewport = () => {
  let el: HTMLDivElement | undefined
  const [scrollTop, setScrollTop] = createSignal(0)
  const [height, setHeight] = createSignal(window.innerHeight)
  /**
   * None on the first render, so the rows show sooner (opening a team, coming
   * back from an issue); the margin for fast scrolling follows right after
   * the first frame.
   */
  const [overscan, setOverscan] = createSignal(0)
  onSettled(() => {
    const frame = requestAnimationFrame(() => setOverscan(OVERSCAN))
    return () => cancelAnimationFrame(frame)
  })
  onSettled(() => {
    if (!el) return
    const target = el
    setHeight(target.clientHeight)
    const observer = new ResizeObserver(() => setHeight(target.clientHeight))
    observer.observe(target)
    return () => observer.disconnect()
  })
  return {
    ref: (e: HTMLDivElement) => {
      el = e
    },
    element: () => el,
    onScroll: (e: { currentTarget: HTMLElement }) => setScrollTop(e.currentTarget.scrollTop),
    /** The edges of the band to render, in the element's content. */
    top: () => scrollTop() - overscan(),
    bottom: () => scrollTop() + height() + overscan(),
    /** Scrolls the element, and renders the band there without waiting for the scroll event. */
    scrollTo: (top: number) => {
      if (!el) return
      el.scrollTop = top
      setScrollTop(el.scrollTop)
    }
  }
}
