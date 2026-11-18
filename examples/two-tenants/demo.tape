# Records the compact reel into demo.gif, run it from this folder with: pnpm record
Output demo.gif

Set Shell "bash"
Set FontSize 16
Set Width 1100
Set Height 900
Set Padding 20
Set Theme "Dracula"
Set TypingSpeed 40ms
Set Framerate 12
Set PlaybackSpeed 1

# Warm up the install and the first compile out of frame
Hide
Type "clear" Enter
Show

Type "pnpm start:reel" Sleep 600ms Enter

# Wait for the summary line, then hold the final frame for a few seconds
Wait+Screen@60s /answered inside the caller/
Sleep 4s
