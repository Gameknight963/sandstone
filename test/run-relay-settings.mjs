import {chromium} from 'playwright-core';
import {verify_relay_settings} from './relay-settings.playwright.mjs';
const browser=await chromium.launch({headless:true});
try{console.log(JSON.stringify({passed:await verify_relay_settings(browser)}));}
finally{await browser.close();}
