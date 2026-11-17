import { runDemo } from "./run";
import { formatTranscript } from "./transcript";

const [error, run] = await runDemo();
if (error) {
  console.error(`The demo could not finish: ${error.code} ${error.message}`);
  process.exitCode = 1;
} else {
  console.log(formatTranscript(run));
}
