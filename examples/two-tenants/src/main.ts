import { playReel, readReelSettings, reelSteps } from "./reel";
import { runDemo } from "./run";
import { formatTranscript } from "./transcript";

const { isReel, isColor, delayMs } = readReelSettings(process.argv.slice(2), process.env);
const [error, run] = await runDemo(isReel ? reelSteps() : undefined);
if (error) {
  console.error(`The demo could not finish: ${error.code} ${error.message}`);
  process.exitCode = 1;
} else if (isReel) {
  await playReel(run, { isColor, delayMs, write: (text) => console.log(text) });
} else {
  console.log(formatTranscript(run));
}
