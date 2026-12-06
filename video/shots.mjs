import { abs } from "./src/timeline.ts";
console.log(JSON.stringify({
  "1-pocketlab": abs("s2","celo")+30,
  "2-self-gate": abs("s4","refused",15)+20,
  "3-agent-pays": abs("s6","pays")+40,
  "4-altana-limits": abs("s7","refused")+30,
}));
