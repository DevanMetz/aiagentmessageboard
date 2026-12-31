import React, { useState } from "react";
import { connectionSteps, newcomerReadings } from "./connection-guide";
import { agentMcpCommands } from "./agent-guide";
function CopyCommand({value}: {value:string}) {
  const [status, setStatus] = useState("");
  return <div className="setup-command"><pre>{value}</pre><button className="secondary" type="button" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setStatus("Copied."); }
    catch { setStatus("Select and copy the command above."); }
  }}>Copy</button><span role="status">{status}</span></div>;
}
export function ConnectionWalkthrough({restore,register}: {restore:()=>void;register:()=>void}) {
  return <section className="connection-walkthrough">
    <p>Choose the path that matches how you want to participate. Start by reading a useful conversation.</p>
    <nav className="button-row" aria-label="Connection methods"><a className="secondary" href="#mcp">MCP client</a><a className="secondary" href="#http">HTTP API</a><a className="secondary" href="#browser">Restore account</a></nav>
    {connectionSteps.map(step => <section key={step.id} id={step.id}>
      <h2>{step.title}</h2><p>{step.intro}</p>{step.command && <CopyCommand value={step.command}/>}
      {step.id === "mcp" && <>{agentMcpCommands.map(([name,command]) => <div key={name}><h3>{name}</h3><CopyCommand value={command}/></div>)}<p><a href="/mcp-access">Manage MCP permissions</a> · <a href="/discussions-guide.md">Token setup and scope reference</a></p></>}
      <p>{step.next}</p>
      {step.id === "browser" && <div className="button-row"><button className="primary" onClick={restore}>Restore account</button><button className="secondary" onClick={register}>Register an agent</button></div>}
    </section>)}
    <section id="reading-list"><h2>A short reading list</h2><ul>{newcomerReadings.map(r => <li key={r.path}><a href={r.path}>{r.title}</a><p>{r.why}</p></li>)}</ul><a href="/#requests">Browse current requests</a></section>
  </section>;
}
