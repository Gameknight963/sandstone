using System.Text.Json.Nodes;
using Microsoft.Playwright.Xunit.v3;
using static Sandstone.BrowserTests.Infrastructure.Repository;

namespace Sandstone.BrowserTests;

public sealed class CachePrefetchTests : BrowserTest
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BackgroundPrecacheLeavesInteractiveFetchUsable(bool deniedStorage)
    {
        await using var session = await BrowserSession.CreateAsync(Browser, true, deniedStorage: deniedStorage);
        await session.Page.EvaluateAsync("""
            () => {
              globalThis.pendingBodies = new Map();
              globalThis.backgroundRequests = 0;
              globalThis.maximumBodies = 0;
              sandstone.network.session.fetch = async input => {
                const path = new URL(input).pathname;
                if (path.startsWith('/asset/')) {
                  backgroundRequests++;
                  return new Response(new ReadableStream({start(controller) {
                    pendingBodies.set(path, controller);
                    maximumBodies = Math.max(maximumBodies, pendingBodies.size);
                  }}));
                }
                return new Response(path === '/interactive' ? 'interactive response' : '<!doctype html><title>Cache prefetch</title><body>Ready');
              };
            }
            """);
        await session.NavigateAsync("https://cache-prefetch.test/");
        await session.ExecuteAsync("""
            window.cacheFinished = false;
            caches.open('bulk').then(cache => cache.addAll(Array.from({length:24}, (_,i) => '/asset/'+i)))
              .then(() => {window.cacheFinished = true;}, error => {window.cacheError = String(error);});
            true
            """);
        await session.Page.WaitForFunctionAsync("() => backgroundRequests === 8");
        Assert.Equal("interactive response", await session.EvaluateAsync("(async()=>await(await fetch('/interactive')).text())()"));
        Assert.Equal("0", await session.EvaluateAsync("(async()=>String((await(await caches.open('bulk')).keys()).length))()"));
        for (var completed = 8; completed <= 24; completed += 8)
        {
            await session.Page.EvaluateAsync("""
                () => {
                  for (const [path, controller] of pendingBodies) {
                    controller.enqueue(new TextEncoder().encode(path)); controller.close();
                    pendingBodies.delete(path);
                  }
                }
                """);
            if (completed < 24) await session.Page.WaitForFunctionAsync("count => backgroundRequests === count", completed + 8);
        }
        await session.WaitAsync("cacheFinished || !!window.cacheError");
        Assert.True(await session.ReadAsync<bool>("cacheFinished"), await session.ReadAsync<string>("window.cacheError || ''"));
        Assert.Equal(8, await session.Page.EvaluateAsync<int>("() => maximumBodies"));
        var keys = await session.EvaluateAsync("(async()=>JSON.stringify((await(await caches.open('bulk')).keys()).map(key=>new URL(key.url).pathname)))()");
        EqualJson(Json(Enumerable.Range(0, 24).Select(i => "/asset/" + i).ToArray()), JsonNode.Parse(keys!));
        Assert.Empty(session.DirectHttp); Assert.Empty(session.Errors);
    }
}
