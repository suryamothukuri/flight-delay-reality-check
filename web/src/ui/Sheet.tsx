import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

interface Props {
  title: ReactNode;
  wide?: boolean;
  onClose(): void;
  children: ReactNode;
}

/** A modal panel. The native dialog keeps focus inside and closes on Escape. */
export function Sheet({ title, wide, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  // A layout effect closes the dialog while it is still in the page, so focus returns to the opener.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "sheet wide" : "sheet"}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose(); // the backdrop
      }}
    >
      <div className="sheet-body">
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" className="quiet" onClick={onClose}>Close</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
