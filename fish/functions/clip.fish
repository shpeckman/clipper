# Linked from ~/.config/fish/functions/clip.fish; finds the package from its own location.
function clip --description 'Find parts of a video with pi and save them as clips'
    set -l usage 'Usage: clip [OPTIONS] [VIDEO] [WHAT TO FIND...]
       clip --continue [WHAT TO CHANGE...]

On a terminal, clip asks for whatever you leave out, and lets you follow up after each answer.

  -c, --continue     Go on with the last conversation
  -o, --output DIR   Folder for the clips (default: beside the video)
  -m, --model MODEL  Pi model to use, or the folder or .gguf file of a local one; must take
                     images (default: deepseek/deepseek-flash, or with --continue the one
                     used before)
      --once         Stop after one answer
  -h, --help         Show this help

Examples:
  clip
  clip talk.mp4 the part where the demo crashes
  clip -m ~/models/gemma-4-12b talk.mp4 the part where the demo crashes
  clip -c start it two seconds earlier'

    argparse --name=clip --stop-nonopt h/help c/continue o/output= m/model= once -- $argv
    or return 2
    if set -q _flag_help
        printf '%s\n' $usage
        return 0
    end
    if set -q _flag_continue; and set -q _flag_output
        echo 'clip: --output cannot change with --continue; name the folder in your request instead' >&2
        return 2
    end

    set -l interactive
    if isatty stdin; and isatty stdout; and command -q gum
        set interactive yes
    end
    set -l sessions (path resolve -- (set -q XDG_CACHE_HOME[1]; and echo $XDG_CACHE_HOME; or echo ~/.cache))/clipper/sessions
    # Names start with the time, so this is newest first.
    set -l conversations (path sort --reverse -- $sessions/*.jsonl)

    # Local models are named by their path, so a conversation knows where its model is.
    set -l model deepseek/deepseek-flash
    if set -q _flag_model
        set model $_flag_model
        if test -d "$model"; or string match -qi '*.gguf' -- "$model"
            set model local/(path resolve -- "$model")
        end
    end

    set -l session
    set -l folder
    set -l video
    if set -q _flag_continue
        if not set -q conversations[1]
            echo 'clip: no conversation to continue' >&2
            return 1
        end
        set -l origin (command head -n 1 -- $conversations[1] | command jq -r '.id, .cwd')
        set session $origin[1]
        set folder $origin[2]
        if not set -q _flag_model
            set model (command jq -r 'select(.type == "model_change") | "\(.provider)/\(.modelId)"' $conversations[1] | tail -n 1)
        end
        if not test -d "$folder"
            echo "clip: the folder of the last conversation is gone: $folder" >&2
            return 1
        end
    else
        set video $argv[1]
        set -e argv[1]
        if test -z "$video"
            if test -z "$interactive"
                printf '%s\n' $usage >&2
                return 2
            end
            set video (__clip_pick_video)
            or return 130
        end
        if not test -f "$video"
            echo "clip: no such video: $video" >&2
            return 1
        end
        set video (path resolve -- "$video")
        set folder (path dirname -- "$video")
        if set -q _flag_output
            set folder (path resolve -- "$_flag_output")
            command mkdir -p -- "$folder"
            or return 1
        end
    end

    set -l request (string join ' ' -- $argv | string trim)
    if test -z "$request"
        if test -z "$interactive"
            printf '%s\n' $usage >&2
            return 2
        end
        if set -q _flag_continue
            set request (__clip_ask 'What should change?' 'start it two seconds earlier')
        else
            set request (__clip_ask "What should I find in "(path basename -- "$video")"?" 'the part where ...')
        end
        or return 130
    end

    set -l follow_up
    if test -n "$interactive"; and not set -q _flag_once
        set follow_up yes
    end

    set -l message
    if set -q _flag_continue
        set message (__clip_plain_message $request)
    else
        command mkdir -p -- $sessions
        or return 1
        # Frames make conversations large, so only the last ten are kept.
        set -l old $conversations[10..-1]
        if set -q old[1]
            command rm -f -- $old
        end

        set -l questions 'Nobody can answer questions during this run.'
        if test -n "$follow_up"
            set questions 'If you cannot tell what is wanted, cut nothing, ask one short question and stop; the user answers next.'
        end
        set -l text "\"$video\" $request"\n\n"Save every clip in \"$folder\". $questions"
        # As one quoted argument, so that pi keeps quotes and line breaks as they are.
        set message "/clip '"(string replace -a "'" "\\'" -- $text | string collect)"'"
    end

    set -l clips
    while true
        set -l reply (__clip_turn "$sessions" "$folder" "$session" "$model" "$message")
        set -l state $reply[1]
        # Pi did not start or broke off, and has said why; another turn would end the same way.
        test "$state" = failed
        and return 1

        set session $reply[2]
        if test -n "$reply[3]"
            if test -n "$interactive"
                printf '%s\n' $reply[3] | command gum format
                echo
            else
                printf '%s\n' $reply[3]
            end
        end
        for file in $reply[4..-1]
            contains -- $file $clips
            or set -a clips $file
        end

        if test -z "$follow_up"
            test "$state" = none
            and echo 'clip: no clip saved' >&2
            test "$state" = saved
            return
        end

        set request (__clip_next $clips)
        or break
        set message (__clip_plain_message $request)
    end
    set -q clips[1]
end

# Prints the path of a video chosen from the current folder and the video folder, newest first.
function __clip_pick_video
    set -l roots (path resolve -- $PWD)
    set -l videos (command -q xdg-user-dir; and command xdg-user-dir VIDEOS; or echo ~/Videos)
    if test -d "$videos"; and not string match -q -- "$roots[1]/*" "$videos/"; and test "$videos" != "$roots[1]"
        set -a roots $videos
    end

    set -l names
    for extension in mp4 mkv mov webm avi m4v ts m2ts mts mpg mpeg wmv flv
        set -a names -o -iname "*.$extension"
    end
    set -l found (command find $roots -mindepth 1 -maxdepth 4 \( -name '.*' -o -name node_modules \) -prune \
        -o -type f \( $names[2..-1] \) -printf '%T@\t%p\n' 2>/dev/null | command sort -rn | string replace -r '^[^\t]*\t' '')

    set -l browse 'Browse all files ...'
    set -l shown (string replace -r -- '^'(string escape --style=regex -- $HOME)'/' '~/' $found)
    set -l choice (printf '%s\n' $shown $browse | command gum filter --height 15 \
        --header 'Which video?' --placeholder 'Type to search')
    or return
    if test "$choice" = "$browse"
        __clip_browse
        return
    end
    set -l index (contains --index -- "$choice" $shown)
    and printf '%s\n' $found[$index]
end

# Prints the path of a file chosen by walking through folders, starting in the current one.
# Not "gum file": version 2.0.2 hides the first entry.
function __clip_browse
    set -l folder $PWD
    while true
        set -l entries (command find -L $folder -mindepth 1 -maxdepth 1 -not -name '.*' \
            \( -type d -printf '%f/\n' -o -type f -printf '%f\n' \) 2>/dev/null | command sort -f)
        set -l choice (printf '%s\n' $entries ../ | command gum filter --height 15 \
            --header "$folder" --placeholder 'Type to search')
        or return
        set -l target (path resolve -- "$folder/$choice")
        if not test -d "$target"
            printf '%s\n' $target
            return
        end
        set folder $target
    end
end

# Asks for a line of text. Fails when it is cancelled or left empty.
function __clip_ask --argument-names header placeholder
    set -l text (command gum input --width 0 --char-limit 0 --header "$header" --placeholder "$placeholder" | string trim)
    test -n "$text"
    and printf '%s\n' $text
end

# Asks what to do after an answer. Prints the next request, or fails when the user is done.
function __clip_next
    set -l play
    for file in $argv
        set -a play "Play "(path basename -- $file)
    end
    while true
        set -l choice (command gum choose --header 'What next?' 'Follow up' $play Done)
        or return
        switch $choice
            case 'Follow up'
                # Cancelling the text returns to the menu.
                __clip_ask 'What should change, or what else should I find?' 'start it two seconds earlier'
                and return
            case Done
                return 1
            case '*'
                set -l file $argv[(contains --index -- $choice $play)]
                if command -q mpv
                    command mpv --really-quiet -- $file </dev/tty >/dev/tty
                else
                    command xdg-open $file >/dev/null 2>&1
                end
        end
    end
end

# A leading space keeps pi from reading "/name" as a command and "@name" as a file.
function __clip_plain_message
    printf ' %s\n' "$argv"
end

# Runs one turn and shows its progress on stderr. Prints, each ended by NUL: the state
# (saved, none, error or failed), the session ID, the summary, and the path of every clip saved.
function __clip_turn --argument-names sessions folder session model message
    set -l package (path resolve -- (status filename) | path dirname | path dirname | path dirname)
    # Only the clipper package and its tools: no other extensions, project files or shell access.
    set -l options --print --mode json --session-dir "$sessions" --no-approve --no-mcp \
        --no-extensions --no-skills --no-context-files \
        --extension "$package/pi/extensions/index.ts" \
        --prompt-template "$package/pi/commands/clip.md" \
        --tools 'video_*'
    if test -n "$session"
        set -a options --session-id "$session"
    end
    if test -n "$model"
        set -a options --model "$model"
    end
    set -l first_step Thinking
    set -lx CLIPPER_LOCAL_MODEL (string replace -f -r '^local/' '' -- "$model")
    if test -n "$CLIPPER_LOCAL_MODEL"
        set -a options --extension "$package/pi/extensions/local.ts"
        set first_step 'Loading the model'
    end

    # On a terminal the progress is one line that rewrites itself.
    set -l before ''
    set -l after \n
    if isatty stderr
        set before \r\e'[K'
        set after ''
    end

    # Pi waits for stdin to end, so it gets none. It must not run inside a block here:
    # fish holds back the output of a block until it ends, and Ctrl-C would not stop pi.
    command env -C "$folder" pi $options -- "$message" </dev/null | command jq -n --raw-output0 --arg before "$before" --arg after "$after" --arg first_step "$first_step" '
        {
            video_probe: "Reading video info",
            video_transcript: "Searching speech",
            video_frames: "Looking at frames",
            video_clip: "Cutting"
        } as $steps
        | def show($line): . as $state | ($before + $line + $after | stderr) | $state;
        def text: [.content[]? | select(.type == "text").text] | join("\n");
        def range: [.start, .end] | if all(. == null) then "" else " " + (map(. // "") | join(" - ")) end;

        reduce inputs as $event ({session: "", clips: [], summary: "", error: null, finished: false} | show($first_step);
            if $event.type == "session" then
                .session = $event.id
                | if $first_step == "Thinking" then . else show("Thinking") end
            elif $event.type == "tool_execution_start" then
                show(($steps[$event.toolName] // $event.toolName) + ($event.args | range))
            elif $event.type == "tool_execution_update" then
                show($event.partialResult | text)
            elif $event.type == "tool_execution_end" and $event.toolName == "video_clip" and ($event.isError | not) then
                .clips += [$event.result | text | capture("^Saved (?<path>.*)").path]
            elif $event.type == "message_end" and $event.message.role == "assistant" then
                .summary = ($event.message | text)
                | .error = (if $event.message.stopReason | IN("error", "aborted", "length")
                    then $event.message.errorMessage // "stopped early: \($event.message.stopReason)"
                    else null end)
            elif $event.type == "agent_end" then
                .finished = ($event.willRetry | not)
            else . end)
        | (if $after == "" then $before | stderr | empty else empty end),
          (if .error then "clip: \(.error)\n" | stderr | empty else empty end),
          (if .finished | not then "failed" elif .error then "error" elif .clips == [] then "none" else "saved" end),
          .session, .summary, .clips[]' | string split0
end
