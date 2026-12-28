import { retry, type FileName, type Loadable } from "../exports/store";

/** Loading and failure states for one data file. */
export function Status({ file, name, what }: { file: Loadable<unknown>; name: FileName; what: string }) {
  if (file.status === "error") {
    return (
      <div className="status" role="alert">
        <p>{what} did not load. {file.message}</p>
        <button type="button" className="quiet" onClick={() => retry(name)}>Try again</button>
      </div>
    );
  }
  return <p className="status" role="status">Loading {what.toLowerCase()}</p>;
}
