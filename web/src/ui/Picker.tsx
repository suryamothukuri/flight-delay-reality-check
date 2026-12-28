import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export interface PickerOption {
  value: string;
  label: string;
  code?: string;
  note?: string;
}

interface Props {
  label: string;
  options: PickerOption[];
  value: string | null;
  placeholder?: string;
  onChange(value: string): void;
}

/** A dropdown list with keyboard support: arrows, Home, End, typing to jump, Enter and Escape. */
export function Picker({ label, options, value, placeholder = "Choose", onChange }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const show = () => {
    setActive(Math.max(0, options.findIndex((option) => option.value === value)));
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last,
    };
    if (key in moves) {
      event.preventDefault();
      setActive(moves[key]!);
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      choose(active);
    } else if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (key === "Tab") {
      setOpen(false);
    } else if (key.length === 1) {
      const now = event.timeStamp;
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + key.toLowerCase(), at: now };
      const hit = options.findIndex(
        (option) =>
          option.label.toLowerCase().startsWith(typed.current.text) ||
          option.code?.toLowerCase().startsWith(typed.current.text),
      );
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <div className="picker" ref={root}>
      <span id={`${id}-label`} className="picker-label">{label}</span>
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <span id={`${id}-value`}>
          {selected ? <>{selected.code && <b className="mono">{selected.code}</b>} {selected.label}</> : placeholder}
        </span>
        <svg viewBox="0 0 10 6" width="10" height="6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
      </button>
      <ul role="listbox" id={`${id}-list`} aria-labelledby={`${id}-label`} ref={list} hidden={!open}>
        {options.map((option, i) => (
          // Keyboard handling is on the button, which keeps focus while the list is open.
          <li
            key={option.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={option.value === value}
            className={i === active ? "active" : undefined}
            onPointerMove={() => setActive(i)}
            onClick={() => choose(i)}
          >
            {option.code && <b className="mono">{option.code}</b>} {option.label}
            {option.note && <small>{option.note}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}
