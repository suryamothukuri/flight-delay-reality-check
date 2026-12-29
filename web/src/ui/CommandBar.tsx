import { useId, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { describeQuery } from "../query/describe";
import type { Airport, PlaceIndex } from "../query/places";
import type { LocalParser } from "../query/localParser";
import { settle } from "../query/pickRoute";
import { stateOf } from "../query/states";
import type { ParsedQuery } from "../query/types";
import type { RouteIndex } from "../exports/types";

interface Props {
  parser: LocalParser;
  places: PlaceIndex;
  /** Which routes are flown, once loaded. Only the wording of the suggestions needs it: a search waits for it itself. */
  index: RouteIndex | null;
  /** The box was used, so a search is likely. */
  onReady(): void;
  /** `text` is given only when the words typed were searched as they are. */
  onSearch(query: ParsedQuery, text?: string): void;
}

const fragmentOf = (text: string) => /^(?:.*\b(?:from|to|into)\s+)?([^,]*)$/i.exec(text)?.[1] ?? "";

/** The search box: free text such as "Chicago to Austin, Friday evening", with airport suggestions. */
export function CommandBar({ parser, places, index, onReady, onSearch }: Props) {
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const parsed = useMemo(() => parser.parse(text), [parser, text]);
  const reading = describeQuery(settle(parsed, index, places), places);
  const airports = useMemo(() => {
    const fragment = fragmentOf(text);
    return /\s(?:to|into)\s*$/i.test(text) ? [] : places.suggest(fragment);
  }, [places, text]);
  const showReading = reading.length > 0 && (reading.length > 1 || !!(parsed.origin && parsed.dest) || !!parsed.state);
  const total = (showReading ? 1 : 0) + airports.length;
  const visible = open && total > 0;

  const search = (query: ParsedQuery, words?: string) => {
    onSearch(query, words);
    setOpen(false);
    setActive(-1);
  };
  const pick = (index: number) => {
    if (showReading && index === 0) return search(parsed);
    const airport = airports[index - (showReading ? 1 : 0)];
    if (airport) pickAirport(airport);
  };
  const pickAirport = (airport: Airport) => {
    const fragment = fragmentOf(text);
    const before = text.slice(0, text.length - fragment.length);
    // SAT or SUN alone would be read as a day, so a picked airport always gets its from or to.
    const slot = /\b(?:from|to|into)\s+$/i.test(before) ? "" : parser.parse(before).origin ? "to " : "from ";
    const query = parser.parse(`${before}${slot}${airport.iata}`);
    setText(query.dest ? `${before}${airport.iata}` : `${before}${airport.iata} to `);
    search(query);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (visible && active >= 0) pick(active);
    else if (text.trim()) search(parsed, text);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (total) setActive((now) => (event.key === "ArrowDown" ? (now + 1) % total : (now <= 0 ? total : now) - 1));
    } else if (event.key === "Escape") {
      setOpen(false);
      setActive(-1);
    }
  };
  const option = (index: number) => ({
    id: `${id}-${index}`,
    role: "option" as const,
    "aria-selected": index === active,
    className: index === active ? "active" : undefined,
    onPointerDown: (event: React.PointerEvent) => event.preventDefault(), // keep focus in the box
    onClick: () => pick(index),
  });

  return (
    <>
    <form className="command" role="search" onSubmit={submit}>
      <label htmlFor={id} className="sr-only">Search a route</label>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-describedby={`${id}-scope`}
        aria-expanded={visible}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={visible && active >= 0 ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Chicago to Austin, Friday evening"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => {
          setOpen(true);
          onReady();
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <button type="submit">Check</button>
      <ul id={`${id}-list`} role="listbox" aria-label="Suggestions" hidden={!visible}>
        {showReading && <li {...option(0)}><span>{reading.join(", ")}</span><small>Search for this</small></li>}
        {airports.map((airport, i) => (
          <li key={airport.iata} {...option(i + (showReading ? 1 : 0))}>
            <b className="mono">{airport.iata}</b>
            <span>{airport.municipality}, {stateOf(airport)}</span>
            {airport.aliases && <small>was {airport.aliases}</small>}
          </li>
        ))}
      </ul>
    </form>
    <p id={`${id}-scope`} className="scope-line">Flights from the 50 busiest U.S. airports.</p>
    </>
  );
}
