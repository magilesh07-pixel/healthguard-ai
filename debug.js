const puppeteer = require('puppeteer');
(async () => {
    try {
        const browser = await puppeteer.launch({headless: 'new'});
        const page = await browser.newPage();
        
        page.on('console', msg => console.log('BROWSER_CONSOLE:', msg.text()));
        page.on('pageerror', err => console.log('BROWSER_ERROR:', err.message));
        
        await page.goto('http://localhost:5173', { waitUntil: 'networkidle0' });
        await new Promise(r => setTimeout(r, 1000));
        await browser.close();
    } catch (err) {
        console.error(err);
    }
})();
