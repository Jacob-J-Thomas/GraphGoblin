// Two disposable executables from one source. No file access except a synthetic request log
// and the optional negative-case flag in the folder that contains these executables.
using System;
using System.Collections.Generic;
using System.IO;
using System.Web.Script.Serialization;

class Harness {
    static JavaScriptSerializer json = new JavaScriptSerializer();
    static void Emit(object record) { Console.WriteLine(json.Serialize(record)); }
    static string Value(string[] args, string name) {
        var i = Array.IndexOf(args, name);
        if (i < 0 || i + 1 >= args.Length) throw new Exception("missing argument");
        return args[i + 1];
    }
    public static void Main(string[] args) {
        var claude = Path.GetFileName(Environment.GetCommandLineArgs()[0]) == "claude.exe";
        if (Array.IndexOf(args, "--version") >= 0) {
            Console.WriteLine(claude ? "2.1.326" : "codex-cli 0.160.0");
            return;
        }
        if (Array.IndexOf(args, "--help") >= 0) {
            Console.WriteLine(claude
                ? "--safe-mode --restricted --setting-sources --strict-mcp-config --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume"
                : "--json --model --sandbox --cd --skip-git-repo-check --output-schema --config");
            return;
        }
        if (Array.IndexOf(args, "status") >= 0) {
            if (claude) Emit(new { authMethod = "claude.ai" });
            else Console.WriteLine("Logged in using ChatGPT");
            return;
        }
        if (Array.IndexOf(args, "mcp") >= 0) { Console.WriteLine("[]"); return; }
        var folder = AppDomain.CurrentDomain.BaseDirectory;
        var model = Value(args, "--model");
        var effort = claude ? Value(args, "--effort") : "";
        if (!claude) foreach (var arg in args) {
            if (arg.StartsWith("model_reasoning_effort=")) effort = arg.Split('=')[1].Trim('"');
        }
        var decision = Array.IndexOf(args, "--output-schema") >= 0;
        var input = Console.In.ReadToEnd();
        var probe = claude && input.Contains("\"shouldQuery\":false");
        var harness = claude ? "claude" : "codex";
        var kind = decision ? "decision" : "inference";
        if (!probe) File.AppendAllText(Path.Combine(folder, "calls.jsonl"),
            json.Serialize(new { harness, kind, model, effort }) + "\n");
        var session = Guid.NewGuid().ToString();
        if (claude) {
            var empty = new object[0];
            Emit(new { type = "control_response", response = new {
                subtype = "success", request_id = "graphgoblin-initialize", response = new { commands = empty }
            } });
            Emit(new { type = "system", subtype = "init", session_id = session, model,
                tools = Value(args, "--tools").Split(','), permissionMode = "dontAsk", apiKeySource = "none",
                mcp_servers = empty, plugins = empty, skills = empty });
            var usage = new Dictionary<string,object>();
            if (!probe) usage[File.Exists(Path.Combine(folder, "mismatch")) ? "claude-fable-5-1" : model] = new {};
            Emit(new { type = "result", subtype = "success", session_id = session, is_error = false,
                num_turns = probe ? 0 : 1, duration_api_ms = 0, total_cost_usd = 0, modelUsage = usage,
                usage = new { input_tokens = 0, output_tokens = 0 }, result = probe ? "" : "ok" });
        } else {
            var text = decision ? json.Serialize(new { route = "ok", confidence = 1, reasoning = "ok" }) : "ok";
            Emit(new { type = "thread.started", thread_id = session });
            Emit(new { type = "turn.started" });
            Emit(new { type = "item.completed", item = new { id = "check", type = "agent_message", text } });
            Emit(new { type = "turn.completed", usage = new { input_tokens = 1, output_tokens = 1 } });
        }
    }
}
