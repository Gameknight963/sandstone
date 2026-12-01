using Microsoft.Playwright.Xunit.v3;
using Sandstone.BrowserTests.Infrastructure;

namespace Sandstone.BrowserTests;

public sealed class GamepadTests : BrowserTest
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task NestedSourceGrantsAndExplicitDenialsMatchNative(bool proxied)
    {
        await using var session = await BrowserSession.CreateAsync(Browser, proxied);
        const string child = "<script>let allowed=true;try{navigator.getGamepads()}catch(e){allowed=false;if(e.name!=='SecurityError')throw e}parent.postMessage({id:name,allowed},'*')</script>";
        const string parent = "<script>globalThis.results=[];addEventListener('message',e=>results.push(e.data))</script>" +
            "<iframe name='source' src='/child' allow='gamepad'></iframe>" +
            "<iframe name='none' src='/child' allow=\"gamepad 'none'\"></iframe>" +
            "<iframe name='origin' src='/child' allow='gamepad https://gamepad-fixture.test'></iframe>" +
            "<iframe name='default' src='/child'></iframe>";
        if (proxied)
            await session.Page.EvaluateAsync("({parent,child})=>{sandstone.network.session.fetch=async url=>new Response(new URL(url).pathname==='/child'?child:parent,{headers:{'content-type':'text/html'}});}", new { parent, child });
        else
            await session.Page.RouteAsync("https://gamepad-fixture.test/**", route => route.FulfillAsync(new() { ContentType = "text/html", Body = new Uri(route.Request.Url).AbsolutePath == "/child" ? child : parent }));
        await session.NavigateAsync("https://gamepad-fixture.test/");
        await session.WaitAsync("results.length===4");
        Assert.Equal("default:true,none:false,origin:true,source:true", await session.ReadAsync<string>("results.sort((a,b)=>a.id.localeCompare(b.id)).map(r=>r.id+':'+r.allowed).join(',')"));
        Assert.Empty(session.Errors); Assert.Empty(session.DirectHttp);
    }
}
