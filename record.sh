#!/bin/bash
# record.sh - Records audio from the microphone with ffmpeg until you press q
# Usage: ./record.sh output.wav

OUTPUT="${1:-recording.wav}"

if [ ! -f "$OUTPUT" ]; then
  : # ok, it does not exist yet and will be created
fi

echo "🎙️  Recording... (press 'q' to stop)"
echo "Output file: $OUTPUT"
echo ""

ffmpeg -y -f avfoundation -i ":default" -ar 16000 -ac 1 -c:a pcm_s16le "$OUTPUT" 2>&1 | grep -vE "^(frame=|size=)"

echo ""
echo "✅ Recording finished: $OUTPUT"
echo "Size: $(du -h "$OUTPUT" | cut -f1)"
