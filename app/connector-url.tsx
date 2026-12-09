"use client";

import { useState, useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** Shows this site's MCP endpoint (whatever domain it is served from) with a copy button. */
export function ConnectorUrl() {
  const url = useSyncExternalStore(
    subscribe,
    () => `${window.location.origin}/api/mcp`,
    () => "https://<this-site>/api/mcp",
  );
  const [copied, setCopied] = useState(false);

  return (
    <div className="url">
      <code>{url}</code>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
