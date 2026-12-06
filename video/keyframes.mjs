import { SCENES, abs, TOTAL } from "./src/timeline.ts";
const pts = { s1_bug: abs("s1","gone")+12, s2_intro: abs("s2","celo")+10, s3_order: abs("s3","task")+8, s3_pay: abs("s3","agent")+20, s4_gate: abs("s4","refused",15)+10, s5_mark: abs("s5","second")+20, s6_paid: abs("s6","pays")+14, s6_tag: abs("s6","chain")+14, s7_refused: abs("s7","refused")+16, s8_end: TOTAL-20 };
console.log(JSON.stringify(pts), "total", TOTAL, (TOTAL/30).toFixed(1)+"s");
