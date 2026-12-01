using Microsoft.Playwright.Xunit.v3;
using Sandstone.BrowserTests.Infrastructure;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using System.Net;

namespace Sandstone.BrowserTests;

public sealed class WorkletTests : BrowserTest
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AudioProcessorsRenderRelayedCyclesWithStableModuleIdentity(bool proxied)
    {
        await using var session = await BrowserSession.CreateAsync(Browser, proxied);
        var sources = new Dictionary<string, string>
        {
            ["/syntax.js"] = "export const = ;",
            ["/code/processor.js"] = """
                import {amplitude,url} from './gain.js';
                registerProcessor('sandstone-fixture',class extends AudioWorkletProcessor{
                  constructor(){super();this.port.postMessage({entry:import.meta.url,dependency:url,stable:import.meta===import.meta,prototype:Object.getPrototypeOf(import.meta)===null,runs:globalThis.gainRuns});}
                  process(inputs,outputs){for(const channel of outputs[0])channel.fill(amplitude());return false;}
                });
                """,
            ["/code/gain.js"] = "import {bias} from './bias.js';export const amplitude=()=>bias()+.125;export const url=import.meta.url;globalThis.gainRuns=(globalThis.gainRuns||0)+1;",
            ["/code/bias.js"] = "import {amplitude} from './gain.js';export function bias(){return .125;}export const ready=()=>typeof amplitude==='function';"
        };
        const string html = "<!doctype html><body>Audio worklet fixture";
        // Worklet fetches are not consistently exposed to Playwright routing.
        // Serve the native control over a real loopback HTTP connection.
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        server.Run(async context =>
        {
            var path = context.Request.Path.Value!;
            context.Response.ContentType = sources.ContainsKey(path) ? "text/javascript" : "text/html";
            await context.Response.WriteAsync(sources.GetValueOrDefault(path, html));
        });
        await server.StartAsync(TestContext.Current.CancellationToken);
        var origin = server.Urls.Single();
        if (proxied)
            await session.Page.EvaluateAsync("""
                ({sources,html})=>{
                  globalThis.workletRequests=[];
                  sandstone.network.session.fetch=async(url,options)=>{
                    const path=new URL(url).pathname;workletRequests.push({path,destination:new Headers(options?.headers).get('sec-fetch-dest')});
                    return new Response(sources[path]||html,{headers:{'content-type':sources[path]?'text/javascript':'text/html'}});
                  };
                }
                """, new { sources, html });
        await session.NavigateAsync(origin + "/");
        if (!await session.ReadAsync<bool>("'audioWorklet' in BaseAudioContext.prototype"))
        {
            // Chromium hides the secure-context API in the opaque file frame.
            // Preserve that native feature detection rather than installing a stub.
            Assert.True(proxied); Assert.False(await session.ReadAsync<bool>("isSecureContext")); return;
        }
        var json = await session.EvaluateAsync("""
            (async()=>{
              const context=new OfflineAudioContext(1,128,48000);
              const errors=[];
              for(const attempt of [()=>context.audioWorklet.addModule('wrong-type'),()=>context.audioWorklet.addModule('syntax.js'),()=>context.audioWorklet.addModule('http://['),()=>context.audioWorklet.addModule('code/processor.js',{credentials:'invalid'}),()=>Worklet.prototype.addModule.call({},'code/processor.js')])
                try{await attempt();errors.push('fulfilled');}catch(error){errors.push(error.name);}
              await context.audioWorklet.addModule('code/processor.js',{credentials:'include'});
              await context.audioWorklet.addModule('code/processor.js');
              const node=new AudioWorkletNode(context,'sandstone-fixture'),message=new Promise(resolve=>node.port.onmessage=e=>resolve(e.data));
              node.connect(context.destination);
              const buffer=await context.startRendering(),metadata=await message;
              node.port.close();
              return JSON.stringify({metadata,errors,samples:[...buffer.getChannelData(0)]});
            })()
            """);
        var result = System.Text.Json.Nodes.JsonNode.Parse(json!);
        Assert.Equal(origin + "/code/processor.js", result!["metadata"]!["entry"]!.GetValue<string>());
        Assert.Equal(origin + "/code/gain.js", result["metadata"]!["dependency"]!.GetValue<string>());
        Assert.True(result["metadata"]!["stable"]!.GetValue<bool>());
        Assert.True(result["metadata"]!["prototype"]!.GetValue<bool>());
        Assert.Equal(1, result["metadata"]!["runs"]!.GetValue<int>());
        // Firefox currently parses HTML responses as JS in native worklets.
        // The relay retains module MIME validation rather than executing them.
        var mimeError = !proxied && Browser.BrowserType.Name == "firefox" ? "SyntaxError" : "AbortError";
        Assert.Equal(new[] { mimeError, "SyntaxError", "SyntaxError", "TypeError", "TypeError" }, result["errors"]!.AsArray().Select(value => value!.GetValue<string>()));
        foreach (var sample in result["samples"]!.AsArray()) Assert.Equal(.25, sample!.GetValue<double>());
        if (proxied) Assert.True(await session.Page.EvaluateAsync<bool>("()=>workletRequests.filter(r=>r.path.endsWith('.js')).every(r=>r.destination==='audioworklet')"));
        Assert.Empty(session.DirectHttp); Assert.Empty(session.Errors);
    }
}
