using Microsoft.Playwright.Xunit.v3;

namespace Sandstone.BrowserTests;

public sealed class PageControlsTests : BrowserTest
{
    private static async Task OpenSettings(IPage page)
    {
        await page.Locator("#menu_button").ClickAsync();
        await page.Locator("#options_button").ClickAsync();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CreateLinkUsesSavedAppearancePreferences(bool siteAppearance)
    {
        await using var session = await BrowserSession.CreateAsync(Browser, true);
        var page = session.Page;
        await OpenSettings(page);
        await page.Locator("#use_site_title").SetCheckedAsync(siteAppearance);
        await page.Locator("#use_site_favicon").SetCheckedAsync(siteAppearance);
        await page.Locator("#close_options_button").ClickAsync();
        var overridden = await page.EvaluateAsync<string>("value=>{const u=new URL(location.href);for(const key of ['title','favicon'])u.searchParams.set(key,value?'sandstone':'site');return u.href;}", siteAppearance);
        await page.GotoAsync(overridden); await session.ReadyAsync();
        await page.Locator("#menu_button").ClickAsync();
        await page.Locator("#create_link_button").ClickAsync();
        Assert.Equal(siteAppearance, await page.Locator("#link_site_title").IsCheckedAsync());
        Assert.Equal(siteAppearance, await page.Locator("#link_site_favicon").IsCheckedAsync());
        const string site = "https://example.com/search?q=a+b&text=hello#section";
        await page.Locator("#link_site_url").FillAsync(site);
        await page.Locator("#link_ui").SelectOptionAsync("none");
        Assert.True(await page.Locator("#link_hidden_note").IsVisibleAsync());
        var link = await page.Locator("#generated_link").InputValueAsync();
        var parsed = await page.EvaluateAsync<string[]>("href=>{const u=new URL(href);return [u.protocol,u.pathname,u.searchParams.get('url'),u.searchParams.get('ui'),u.searchParams.get('title'),u.searchParams.get('favicon')];}", link);
        Assert.Equal(new Uri(Repository.Artifact).Scheme + ":", parsed[0]);
        Assert.Equal(site, parsed[2]); Assert.Equal("none", parsed[3]);
        Assert.Equal(siteAppearance ? "site" : "sandstone", parsed[4]);
        Assert.Equal(siteAppearance ? "site" : "sandstone", parsed[5]);
        await page.EvaluateAsync("()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{globalThis.copiedLink=text;}}})");
        await page.Locator("#copy_link").ClickAsync();
        await page.WaitForFunctionAsync("()=>document.getElementById('link_copy_status').textContent==='Copied.'");
        Assert.Equal(link, await page.EvaluateAsync<string>("()=>globalThis.copiedLink"));
        await page.Keyboard.PressAsync("Escape");
        Assert.False(await page.Locator("#create_link_dialog").IsVisibleAsync());
        Assert.True(await page.Locator("#menu_button").EvaluateAsync<bool>("e=>document.activeElement===e"));
        Assert.Empty(session.Errors); Assert.Empty(session.DirectHttp);
    }

    [Fact]
    public async Task HiddenLinkFadesButCanRevealControlsAndFullyHiddenLinkHasNoButton()
    {
        await using var session = await BrowserSession.CreateAsync(Browser, true);
        var page = session.Page;
        var link = new UriBuilder(Repository.Artifact) { Query = "url=sandstone%3A%2F%2Fhome&ui=hidden" }.Uri.AbsoluteUri;
        await page.GotoAsync(link); await session.ReadyAsync();
        Assert.False(await page.Locator("#address_bar").IsVisibleAsync());
        Assert.True(await page.Locator("#show_ui_button").IsVisibleAsync());
        await page.Mouse.MoveAsync(100, 200);
        await page.WaitForFunctionAsync("()=>getComputedStyle(document.getElementById('show_ui_button')).opacity==='0'");
        await page.Locator("#show_ui_button").HoverAsync();
        await page.WaitForFunctionAsync("()=>getComputedStyle(document.getElementById('show_ui_button')).opacity==='1'");
        await page.Locator("#show_ui_button").ClickAsync();
        Assert.True(await page.Locator("#address_bar").IsVisibleAsync());
        Assert.False(await page.EvaluateAsync<bool>("()=>new URL(location.href).searchParams.has('ui')"));
        await page.GotoAsync(link.Replace("ui=hidden", "ui=none")); await session.ReadyAsync();
        Assert.False(await page.Locator("#address_bar").IsVisibleAsync());
        Assert.False(await page.Locator("#show_ui_button").IsVisibleAsync());
        Assert.Empty(session.Errors); Assert.Empty(session.DirectHttp);
    }

    [Fact]
    public async Task NavigationUpdatesBookmarkUrlAndSiteAppearanceWithoutAddingHistoryEntries()
    {
        await using var session = await BrowserSession.CreateAsync(Browser, true);
        var page = session.Page;
        await OpenSettings(page);
        await page.Locator("#use_site_title").CheckAsync(); await page.Locator("#use_site_favicon").CheckAsync();
        await page.Locator("#close_options_button").ClickAsync();
        await page.EvaluateAsync("""
            async()=>{
              main_frame.special_pages['https://display.test/page']='<!doctype html><title>Site title</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E"><body>Appearance fixture';
              await main_frame.navigate_to('https://display.test/page');
            }
            """);
        await page.WaitForFunctionAsync("()=>document.title==='Site title'");
        await page.WaitForFunctionAsync("()=>document.querySelector('link[rel=icon]').href.startsWith('data:image/svg+xml,')");
        Assert.Equal("https://display.test/page", await page.EvaluateAsync<string>("()=>new URL(location.href).searchParams.get('url')"));
        // Cross-document iframe navigations have their own native entries.
        // Mirroring subsequent same-document changes must not add any more.
        var historyLength = await page.EvaluateAsync<int>("()=>history.length");
        await session.ExecuteAsync("document.title='Updated title'; history.pushState({},'', '/next?value=a+b#section');");
        await page.WaitForFunctionAsync("()=>document.title==='Updated title'");
        Assert.Equal("https://display.test/next?value=a+b#section", await page.EvaluateAsync<string>("()=>new URL(location.href).searchParams.get('url')"));
        Assert.Equal(historyLength, await page.EvaluateAsync<int>("()=>history.length"));
        await OpenSettings(page);
        Assert.Matches("^https://github.com/Gameknight963/sandstone/commit/[a-f0-9]+$", await page.Locator("#version_link").GetAttributeAsync("href") ?? "");
        await page.Locator("#use_site_title").UncheckAsync(); await page.Locator("#use_site_favicon").UncheckAsync();
        Assert.Equal("Sandstone", await page.TitleAsync());
        Assert.Empty(session.Errors); Assert.Empty(session.DirectHttp);
    }
}
