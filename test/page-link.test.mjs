import test from 'node:test';
import assert from 'node:assert/strict';
import {read_page_link,make_page_link} from '../example/page-link.mjs';

test('Bookmark links preserve the HTML path and encode the entire site URL separately',()=>{
  const base='file:///C:/My%20Files/Sandstone.html',site='https://example.com/search?q=a+b&text=\u4e16\u754c#section';
  const href=make_page_link(base,{site,ui:'hidden',title:true,favicon:false}),parsed=new URL(href);
  assert.equal(parsed.pathname,new URL(base).pathname);assert.equal(parsed.searchParams.get('url'),site);
  assert.deepEqual(read_page_link(href),{site,ui:'hidden',title:true,favicon:false});
});

test('Explicit appearance choices override preferences while absent or invalid parameters inherit them',()=>{
  assert.deepEqual(read_page_link('https://host.test/app?ui=invalid&title=invalid'),{site:'sandstone://home',ui:'normal',title:null,favicon:null});
  const href=make_page_link('https://host.test/app?other=value&ui=none&title=site#old',{site:'https://example.com/',ui:'normal'});
  const params=new URL(href).searchParams;
  assert.equal(params.get('other'),'value');assert.equal(params.has('ui'),false);assert.equal(params.has('title'),false);assert.equal(new URL(href).hash,'');
});

test('Legacy hash bookmarks migrate and query bookmarks take precedence',()=>{
  assert.equal(read_page_link('file:///app.html#https://example.com/a').site,'https://example.com/a');
  assert.equal(read_page_link('file:///app.html#https://example.com/a%2Fb?q=%2520').site,'https://example.com/a%2Fb?q=%2520');
  assert.equal(read_page_link('file:///app.html#https%3A%2F%2Fexample.com%2Fa').site,'https://example.com/a');
  assert.equal(read_page_link('file:///app.html?url=https%3A%2F%2Fnew.test%2F&ui=none#https://old.test/').site,'https://new.test/');
  assert.equal(read_page_link('file:///app.html?ui=none').ui,'none');
});
