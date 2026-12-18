#!/bin/sh
# Re-encode the pre-generated phrase library from WAV to AAC (.m4a).
# Speech at 48 kbps mono is transparent enough and cuts the Pages artifact
# from ~13 MB to ~2 MB, which makes every deploy much faster.
set -e
cd "$(dirname "$0")"
for dir in layla karim hala; do
  [ -d "$dir" ] || continue
  for wav in "$dir"/*.wav; do
    [ -e "$wav" ] || continue
    m4a="${wav%.wav}.m4a"
    ffmpeg -v error -y -i "$wav" -c:a aac -b:a 48k -ac 1 -ar 24000 "$m4a"
    rm -f "$wav"
  done
done
echo "done: $(ls */*.m4a 2>/dev/null | wc -l) m4a files"
