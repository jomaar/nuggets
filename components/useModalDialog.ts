'use client'

import { useEffect, useRef, type RefObject } from 'react'

/**
 * Shared lifecycle hook for native modal `<dialog>` sheets and modals:
 *  - Opens via `showModal()` (top layer, inert background, focus return, Esc).
 *  - Syncs native close requests (`Esc`, `closedby="any"`, form close) back to React.
 *  - Provides the Modern Web Guidance pointer-position light-dismiss fallback
 *    for browsers without native `dialog.closedBy` support (Safari), requiring
 *    BOTH pointerdown and pointerup outside the dialog surface so a text drag
 *    ending on the backdrop never dismisses accidentally.
 */
export function useModalDialog(
  open: boolean,
  onClose: () => void,
  surfaceRef?: RefObject<HTMLElement | null>,
): RefObject<HTMLDialogElement | null> {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      onCloseRef.current()
    }
    dialog.addEventListener('close', handleClose)

    // Progressive-enhancement fallback where `closedby="any"` is unsupported (Safari).
    let cleanupFallback: (() => void) | undefined
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false
      const isOutside = (e: PointerEvent) => {
        const target = surfaceRef?.current ?? dialog
        const r = target.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      }
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e)
      }
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) {
          dialog.close()
        }
        pressedOutside = false
      }
      dialog.addEventListener('pointerdown', onPointerDown)
      dialog.addEventListener('pointerup', onPointerUp)
      cleanupFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', handleClose)
      cleanupFallback?.()
    }
  }, [surfaceRef])

  return dialogRef
}
