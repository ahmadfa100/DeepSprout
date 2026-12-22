import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';

export async function verifyGoogleOAuth({base,connection,keys,root,web,signingKey,sql,login,register,onboarding,password}) {
  const clientId = randomUUID(), clientSecret = randomUUID(), accessToken = randomUUID();
  const callback = base+'/signin-google';
  const start = '/account/google/start', complete = '/account/google/complete';
  const connect = '/account/google/connect';
  const home = '/';
  const codes = new Map(), challenges = [], exchanges = [];
  let providerAccount, activeAccount, child, browser, hostOutput = '';
  const provider = createServer(async (req,res) => {
    const url = new URL(req.url,'http://localhost');
    if (url.pathname === '/authorize') {
      const query = url.searchParams;
      if (query.get('redirect_uri') !== callback || query.get('client_id') !== clientId) {
        res.writeHead(400).end('Fixture redirect mismatch');
        return;
      }
      challenges.push(Object.fromEntries(query));
      const proof = randomUUID();
      codes.set(proof,{challenge:query.get('code_challenge'),account:{...providerAccount}});
      const next = new URL(callback);
      next.searchParams.set('state',query.get('state'));
      next.searchParams.set('code',proof);
      const denied = new URL(callback);
      denied.searchParams.set('state',query.get('state'));
      denied.searchParams.set('error','access_denied');
      res.setHeader('Content-Type','text/html');
      res.end('Fake Google account selection <a href="'+next.href.replaceAll('&','&amp;')+
        '">Use this test account</a> <a href="'+denied.href.replaceAll('&','&amp;')+'">Cancel Google sign-in</a>');
      return;
    }
    if (url.pathname === '/token') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const code = form.get('code');
      const entry = codes.get(code);
      codes.delete(code);
      if (!entry || form.get('client_secret') !== clientSecret || form.get('redirect_uri') !== callback ||
          createHash('sha256').update(form.get('code_verifier') || '').digest('base64url') !== entry.challenge) {
        res.writeHead(400).end('Fixture token exchange refused');
        return;
      }
      activeAccount = entry.account;
      exchanges.push(code);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({access_token:accessToken,token_type:'Bearer',expires_in:600}));
      return;
    }
    if (url.pathname === '/userinfo' && req.headers.authorization === 'Bearer '+accessToken) {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(activeAccount));
      return;
    }
    res.writeHead(404).end();
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');
  const fixture = process.env.DEEPSPROUT_TEST_GOOGLE_DLL ||
    join(root,'tests','DeepSprout.GoogleVerification','bin','Debug','net10.0','DeepSprout.GoogleVerification.dll');
  try {
    child = spawn('dotnet',[fixture,'--urls',base],{cwd:web,windowsHide:true,env:{
      ...process.env, ASPNETCORE_ENVIRONMENT:'Development', DOTNET_ENVIRONMENT:'Development',
      ASPNETCORE_APPLICATIONNAME:'DeepSprout.Web', ASPNETCORE_HOSTINGSTARTUPASSEMBLIES:'DeepSprout.GoogleVerification',
      ConnectionStrings__DeepSprout:connection, DataProtection__KeyDirectory:keys,
      Jwt__Issuer:'OnboardingIntegration', Jwt__Audience:'OnboardingIntegration', Jwt__SigningKey:signingKey,
      Smtp__Host:'', Gemini__ApiKey:'',
      Authentication__Google__ClientId:clientId, Authentication__Google__ClientSecret:clientSecret,
      Authentication__Google__PublicOrigin:base, GoogleFixture__Origin:'http://localhost:'+provider.address().port
    }});
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{hostOutput+=chunk;});
    let ready;
    for(let i=0; i<80&&!ready; i++){
      ready = await fetch(base+login).catch(()=>null);
      if(!ready) await delay(250);
    }
    assert.equal(ready?.status,200,'Google fixture app started');
    assert.match(await ready.text(),/Continue with Google/);
    browser = await chromium.launch();
    const errors = [];
    const newPage = async (width=1280) => {
      const page = await browser.newPage({viewport:{width,height:900}});
      page.setDefaultTimeout(8000);
      await page.route('**/*', route => {
        const { hostname } = new URL(route.request().url());
        return ['localhost', '127.0.0.1'].includes(hostname) ? route.continue() : route.abort();
      });
      page.on('pageerror',error=>errors.push(error.message));
      return page;
    };
    const drive = async (page,path,claims) => {
      providerAccount = claims;
      await page.goto(base+path);
      const googleButton = page.getByRole('button',{name:'Continue with Google',exact:true});
      const emailSubmit = page.locator('#login-form button[type=submit], #register-form button[type=submit]');
      await googleButton.waitFor();
      assert.ok((await googleButton.boundingBox()).y > (await emailSubmit.boundingBox()).y);
      await googleButton.click();
      await page.getByRole('link',{name:'Use this test account'}).waitFor();
      return page.getByRole('link',{name:'Use this test account'});
    };
    const session = async page => {
      const response = await page.request.get(base+'/account/session',{maxRedirects:0});
      assert.equal(response.status(),200);
      return response.json();
    };
    const signOut = async page => {
      const {requestToken} = await session(page);
      const response = await page.request.post(base+'/account/logout',{
        headers:{RequestVerificationToken:requestToken},maxRedirects:0
      });
      assert.equal(response.status(),302);
    };
    const id = randomUUID().slice(0,8);
    const google = (name,extra={}) => ({
      sub:'fixture-'+name+'-'+id,email:name+'-'+id+'@gmail.com',email_verified:true,name:'Google Test Account',...extra
    });
    const finishRegistration = async page => {
      await page.getByRole('checkbox',{name:/I agree/}).check();
      await page.getByRole('button',{name:'Create account',exact:true}).click();
    };
    const capture = (page,file) => process.env.DEEPSPROUT_GOOGLE_SCREENSHOTS
      ? page.screenshot({path:join(process.env.DEEPSPROUT_GOOGLE_SCREENSHOTS,file+'.png')}) : Promise.resolve();

    const individual = await newPage();
    const individualClaims = google('individual');
    const pick = await drive(individual,register+'#individual',individualClaims);
    const request = challenges.at(-1);
    assert.equal(request.redirect_uri,callback);
    assert.equal(request.code_challenge_method,'S256');
    assert.deepEqual(request.scope.split(' ').sort(),['email','openid','profile']);
    assert.ok(request.state.length>20);
    const cookies = await individual.context().cookies();
    const correlation = cookies.find(cookie=>cookie.name.includes('Correlation'));
    assert.ok(correlation?.secure && correlation.httpOnly && correlation.sameSite==='None');
    const guest = await newPage(390);
    const count = exchanges.length;
    await guest.goto(await pick.getAttribute('href'));
    await guest.getByText(/Google sign-in could not be completed/).waitFor();
    assert.equal(exchanges.length,count,'A callback without its correlation cookie never exchanges the code');
    await guest.goto(base+'/signin-google?error=access_denied');
    await guest.getByText(/Google sign-in could not be completed/).waitFor();
    await guest.goto(base+'/signin-google?state=invalid&error=access_denied');
    await guest.getByText(/Google sign-in could not be completed/).waitFor();
    assert.equal(exchanges.length,count);
    assert.equal(await guest.locator('canvas.auth-network, footer.auth-footer').count(),0);
    await capture(guest,'google-login-mobile');
    const wrongOrigin = await guest.request.get('http://localhost:'+new URL(base).port+'/signin-google',{maxRedirects:0});
    assert.equal(wrongOrigin.status(),404);
    const noCsrf = await guest.request.post(base+start,{form:{partner:false},maxRedirects:0});
    assert.equal(noCsrf.status(),400);

    await pick.click();
    await individual.getByRole('heading',{name:'Create your DeepSprout account'}).waitFor();
    assert.ok(!new URL(individual.url()).search);
    const external = (await individual.context().cookies()).find(cookie=>cookie.name.includes('GoogleExternal'));
    assert.ok(external?.secure && external.httpOnly && external.sameSite==='Lax');
    const noConsent = await individual.request.post(base+complete,{form:{
      __RequestVerificationToken:await individual.locator('input[name=__RequestVerificationToken]').inputValue(),
      DisplayName:'Google Test Account',AcceptTerms:'false'
    }});
    assert.match(await noConsent.text(),/Accept the terms/);
    const noCompletionCsrf = await individual.request.post(base+complete,{form:{DisplayName:'Google Test Account',AcceptTerms:'true'}});
    assert.equal(noCompletionCsrf.status(),400);
    await capture(individual,'google-registration-desktop');
    await finishRegistration(individual);
    await individual.waitForURL(url=>url.pathname===onboarding);
    assert.equal((await session(individual)).email,individualClaims.email);
    assert.equal((await session(individual)).emailConfirmed,true);
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE LoginProvider='Google' AND ProviderKey='"+individualClaims.sub+"'"),'1');
    assert.equal((await individual.context().cookies()).some(cookie=>cookie.name.includes('GoogleExternal')),false);
    const previousCookie = (await individual.context().cookies()).find(cookie=>cookie.name==='DeepSproutAuth');
    await signOut(individual);
    assert.equal((await fetch(base+'/api/institutions/mine',{
      headers:{Cookie:previousCookie.name+'='+previousCookie.value},redirect:'manual'
    })).status,401);
    const pickAgain = await drive(individual,login+'?returnUrl='+encodeURIComponent('https://example.invalid/'),{
      ...individualClaims,email:google('changed-email').email
    });
    await pickAgain.click();
    await individual.waitForURL(url=>url.pathname===onboarding);
    assert.equal((await session(individual)).email,individualClaims.email,'The provider subject keeps the same identity across an email change');
    await signOut(individual);
    await sql("UPDATE dbo.AspNetUsers SET LockoutEnd=DATEADD(minute,5,SYSUTCDATETIME()) WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await (await drive(individual,login,individualClaims)).click();
    await individual.getByText(/Google sign-in could not be completed/).waitFor();
    await sql("UPDATE dbo.AspNetUsers SET LockoutEnd=NULL WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await sql("UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await (await drive(individual,login,individualClaims)).click();
    await individual.getByText(/Google sign-in could not be completed/).waitFor();

    const partner = await newPage(390);
    await partner.goto(base+register);
    await partner.getByRole('button',{name:/Join as a Partner/}).click();
    await partner.getByRole('button',{name:'Continue as Partner'}).click();
    await capture(partner,'google-partner-entry-mobile');
    const partnerClaims = google('partner',{email:'partner-'+id+'@example.test',hd:'example.test'});
    await (await drive(partner,register+'?partner=true',partnerClaims)).click();
    await partner.getByRole('heading',{name:'Create your Partner account'}).waitFor();
    assert.equal(await partner.evaluate(()=>document.documentElement.scrollWidth),390);
    await capture(partner,'google-partner-registration-mobile');
    await finishRegistration(partner);
    await partner.waitForURL(url=>url.pathname==='/partner/application');
    assert.equal((await session(partner)).emailConfirmed,true);
    assert.equal((await partner.request.get(base+'/api/onboarding')).status(),403);
    assert.deepEqual(await (await partner.request.get(base+'/api/institutions/mine')).json(),[]);
    assert.equal((await partner.request.get(base+'/api/institutions/verification')).status(),403);
    assert.deepEqual(await (await partner.request.get(base+'/api/initiative-staff/mine')).json(),[]);
    assert.equal(await sql("SELECT COUNT(*) FROM personal.IndividualProfile WHERE PersonId=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('"+partnerClaims.email+"'))"),'0');

    for (const claims of [google('unverified',{email_verified:false}),google('missing',{email:undefined}),google('no-sub',{sub:undefined,id:'legacy-id'})]) {
      await (await drive(guest,login,claims)).click();
      await guest.getByText(/Google sign-in could not be completed/).waitFor();
    }
    await drive(guest,login,google('denied'));
    await guest.getByRole('link',{name:'Cancel Google sign-in'}).click();
    await guest.getByText(/Google sign-in could not be completed/).waitFor();

    const createPasswordAccount = async (page, email) => {
      await page.goto(base+register+'#individual');
      await page.locator('#full-name').fill('Local Account');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(password);
      await page.locator('#confirm-password').fill(password);
      await page.locator('#terms').check();
      await page.getByRole('button',{name:'Create account',exact:true}).click();
      await page.waitForURL(url=>url.pathname===onboarding);
    };
    const localClaims = google('local',{email:'phase8c-local-'+id+'@example.test'});
    const local = await newPage(390);
    await createPasswordAccount(local,localClaims.email);
    await sql("UPDATE personal.IndividualProfile SET OnboardingStage='Home' WHERE PersonId=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('"+localClaims.email+"'))");
    await signOut(local);
    await (await drive(local,login,localClaims)).click();
    await local.getByRole('heading',{name:'Connect Google to your account'}).waitFor();
    assert.equal((await local.request.get(base+'/api/institutions/mine',{maxRedirects:0})).status(),401);
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.sub+"'"),'0');
    assert.equal((await local.request.post(base+connect,{form:{password},maxRedirects:0})).status(),400);
    await local.getByLabel('DeepSprout password').fill('incorrect password');
    await local.getByRole('button',{name:'Connect and sign in'}).click();
    await local.getByText(/Your password could not be confirmed/).waitFor();
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.sub+"'"),'0');
    await local.getByLabel('DeepSprout password').fill(password);
    await local.getByRole('button',{name:'Connect and sign in'}).click();
    await local.waitForURL(url=>url.pathname===home);
    assert.equal((await session(local)).email,localClaims.email);
    assert.equal((await session(local)).emailConfirmed,false,'A third-party Google email still needs app confirmation');
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.sub+"'"),'1');
    await signOut(local);
    await (await drive(local,login,localClaims)).click();
    await local.waitForURL(url=>url.pathname===home);

    const manual = await newPage();
    const manualClaims = google('manual');
    await createPasswordAccount(manual,manualClaims.email);
    await manual.goto(base+'/account/profile');
    await manual.getByRole('link',{name:'Connect Google sign-in'}).click();
    await manual.getByLabel('Current password').fill('incorrect password');
    await manual.getByRole('button',{name:'Continue with Google',exact:true}).click();
    await manual.getByText(/Your password could not be confirmed/).waitFor();
    await manual.getByLabel('Current password').fill(password);
    providerAccount=manualClaims;
    await manual.getByRole('button',{name:'Continue with Google',exact:true}).click();
    await manual.getByRole('link',{name:'Use this test account'}).click();
    await manual.getByRole('button',{name:'Connect Google',exact:true}).waitFor();
    const confirmPath = base+'/account/google/link/confirm';
    assert.equal((await manual.request.post(confirmPath,{maxRedirects:0})).status(),400);
    await manual.getByRole('button',{name:'Connect Google',exact:true}).click();
    await manual.waitForURL(url=>url.pathname==='/account/profile');
    assert.equal((await session(manual)).emailConfirmed,true);
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE ProviderKey='"+manualClaims.sub+"'"),'1');

    const first = await newPage(), second = await newPage(390);
    const race = google('concurrent');
    for (const page of [first,second]) {
      await (await drive(page,login,race)).click();
      await page.getByRole('heading',{name:'Create your DeepSprout account'}).waitFor();
    }
    const requests = await Promise.all([first,second].map(async page=>page.request.post(base+complete,{
      maxRedirects:0,form:{__RequestVerificationToken:await page.locator('input[name=__RequestVerificationToken]').inputValue(),
        DisplayName:'Concurrent Test',AcceptTerms:'true'}
    })));
    assert.deepEqual(requests.map(response=>response.status()).sort(),[200,302]);
    assert.equal(await sql("SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail=UPPER('"+race.email+"')"),'1');
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUserLogins WHERE ProviderKey='"+race.sub+"'"),'1');
    assert.equal(await sql("SELECT COUNT(*) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('"+race.email+"')"),'1');
    assert.equal(hostOutput.includes(clientSecret),false);
    assert.equal(hostOutput.includes(accessToken),false);
    assert.ok(exchanges.every(code=>!hostOutput.includes(code)));
    assert.deepEqual(errors,[]);
  } finally {
    if(browser) await browser.close();
    if(child?.exitCode===null && child.signalCode===null){
      const exited=once(child,'exit');
      child.kill();
      await exited;
    }
    await new Promise(resolve=>provider.close(resolve));
  }
}
