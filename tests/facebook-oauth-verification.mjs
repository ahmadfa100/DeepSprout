import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHmac,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createServer as createTcpServer} from 'node:net';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';

// Drives the real Facebook middleware against a local fake Meta provider and a loopback SMTP sink.
export async function verifyFacebookOAuth({base,connection,keys,root,web,signingKey,sql,login,register,onboarding,password}) {
  const appId = randomUUID(), appSecret = randomUUID(), accessToken = randomUUID();
  const callback = base+'/signin-facebook';
  const start = '/account/facebook/start', complete = '/account/facebook/complete';
  const home = '/';
  const unavailable = /Facebook sign-in is temporarily unavailable/;
  const codes = new Map(), challenges = [], exchanges = [], profiles = [], mail = [];
  let providerAccount, activeAccount, child, browser, hostOutput = '';

  const provider = createServer(async (req,res) => {
    const url = new URL(req.url,'http://localhost');
    if (url.pathname === '/dialog/oauth') {
      const query = url.searchParams;
      if (query.get('redirect_uri') !== callback || query.get('client_id') !== appId) {
        res.writeHead(400).end('Fixture redirect mismatch');
        return;
      }
      challenges.push(Object.fromEntries(query));
      const proof = randomUUID();
      codes.set(proof,{...providerAccount});
      const link = extra => {
        const next = new URL(callback);
        next.searchParams.set('state',query.get('state'));
        for (const [key,value] of Object.entries(extra)) next.searchParams.set(key,value);
        return next.href.replaceAll('&','&amp;');
      };
      res.setHeader('Content-Type','text/html');
      res.end('Fake Facebook dialog <a href="'+link({code:proof})+'">Use this test account</a> '+
        '<a href="'+link({error:'access_denied',error_reason:'user_denied'})+'">Cancel Facebook sign-in</a> '+
        '<a href="'+link({error:'server_error'})+'">Simulate provider error</a>');
      return;
    }
    if (url.pathname === '/oauth/access_token') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const code = form.get('code');
      const account = codes.get(code);
      codes.delete(code);
      if (!account || form.get('client_secret') !== appSecret || form.get('redirect_uri') !== callback) {
        res.writeHead(400).end('Fixture token exchange refused');
        return;
      }
      activeAccount = account;
      exchanges.push(code);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({access_token:accessToken,token_type:'bearer',expires_in:600}));
      return;
    }
    if (url.pathname === '/me') {
      const query = url.searchParams;
      const proof = createHmac('sha256',appSecret).update(accessToken).digest('hex');
      if (query.get('access_token') !== accessToken || query.get('appsecret_proof') !== proof) {
        res.writeHead(400).end();
        return;
      }
      profiles.push(query.get('fields'));
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(activeAccount));
      return;
    }
    res.writeHead(404).end();
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');

  // Minimal SMTP sink so Facebook registration exercises the real confirmation email path.
  const sockets = new Set();
  const smtp = createTcpServer(socket => {
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    let buffer = '', data = null, recipient = '';
    socket.on('data',chunk => {
      buffer += chunk;
      while (buffer.includes('\n')) {
        const split = buffer.indexOf('\n');
        const line = buffer.slice(0,split).replace(/\r$/,'');
        buffer = buffer.slice(split+1);
        if (data && line !== '.') { data.push(line); continue; }
        if (data) { mail.push({recipient,body:data.join('\r\n')}); data = null; socket.write('250 queued\r\n'); }
        else if (/^EHLO /i.test(line)) socket.write('250-localhost\r\n250 8BITMIME\r\n');
        else if (/^RCPT TO:/i.test(line)) { recipient = line; socket.write('250 recipient OK\r\n'); }
        else if (line === 'DATA') { data = []; socket.write('354 end data with a dot\r\n'); }
        else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  }).listen(0,'127.0.0.1');
  await once(smtp,'listening');

  const fixture = process.env.DEEPSPROUT_TEST_FACEBOOK_DLL ||
    join(root,'tests','DeepSprout.FacebookVerification','bin','Debug','net10.0','DeepSprout.FacebookVerification.dll');
  try {
    child = spawn('dotnet',[fixture,'--urls',base],{cwd:web,windowsHide:true,env:{
      ...process.env, ASPNETCORE_ENVIRONMENT:'Development', DOTNET_ENVIRONMENT:'Development',
      ASPNETCORE_APPLICATIONNAME:'DeepSprout.Web', ASPNETCORE_HOSTINGSTARTUPASSEMBLIES:'DeepSprout.FacebookVerification',
      ConnectionStrings__DeepSprout:connection, DataProtection__KeyDirectory:keys,
      Jwt__Issuer:'OnboardingIntegration', Jwt__Audience:'OnboardingIntegration', Jwt__SigningKey:signingKey,
      Gemini__ApiKey:'', Authentication__Google__ClientId:'', Authentication__Google__ClientSecret:'',
      Smtp__Host:'127.0.0.1', Smtp__Port:String(smtp.address().port), Smtp__Security:'Loopback',
      Smtp__Username:'', Smtp__Password:'', Smtp__SenderEmail:'verification@deepsprout.internal', Smtp__PublicOrigin:base,
      Authentication__Facebook__AppId:appId, Authentication__Facebook__AppSecret:appSecret,
      Authentication__Facebook__PublicOrigin:base, FacebookFixture__Origin:'http://localhost:'+provider.address().port
    }});
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{hostOutput+=chunk;});
    let ready;
    for (let i=0; i<80&&!ready; i++) {
      ready = await fetch(base+login).catch(()=>null);
      if (!ready) await delay(250);
    }
    assert.equal(ready?.status,200,'Facebook fixture app started');
    const loginHtml = await ready.text();
    assert.match(loginHtml,/Continue with Facebook/);
    assert.doesNotMatch(loginHtml,new RegExp(appSecret),'The App Secret never reaches the browser');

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
      // External fonts can delay the load event; the server-rendered button is ready at DOMContentLoaded.
      await page.goto(base+path,{waitUntil:'domcontentloaded'});
      const button = page.getByRole('button',{name:'Continue with Facebook',exact:true});
      await button.click();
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
      assert.equal((await page.request.post(base+'/account/logout',{
        headers:{RequestVerificationToken:requestToken},maxRedirects:0})).status(),302);
    };
    const count = query => sql('SELECT COUNT(*) FROM '+query);
    const personOf = email => "(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('"+email+"'))";
    const id = randomUUID().slice(0,8);
    const facebook = (name,extra={}) => ({id:'10'+Math.floor(Math.random()*1e12)+name.length,
      name:'Facebook Test Account',email:'fb-'+name+'-'+id+'@deepsprout.internal',...extra});
    const finish = async (page,email) => {
      if (email !== undefined) await page.getByLabel('Email').fill(email);
      await page.getByRole('checkbox',{name:/I agree/}).check();
      await page.getByRole('button',{name:'Create account',exact:true}).click();
    };
    const confirmFromMail = async (page,email) => {
      const message = mail.findLast(item=>item.recipient.toLowerCase().includes(email.toLowerCase()));
      assert.ok(message,'A DeepSprout confirmation email was sent to '+email);
      const body = message.body.replace(/=\r\n/g,'').replace(/=3D/g,'=');
      const link = body.match(/https?:\/\/[^\s]+\/account\/confirm-email#[^\s]+/)[0];
      assert.equal(new URL(link).origin,base);
      await page.goto(link);
      await page.getByRole('button',{name:'Confirm email',exact:true}).click();
      await page.getByRole('heading',{name:'Email confirmed'}).waitFor();
    };
    const capture = (page,file) => process.env.DEEPSPROUT_FACEBOOK_SCREENSHOTS
      ? page.screenshot({path:join(process.env.DEEPSPROUT_FACEBOOK_SCREENSHOTS,file+'.png'),fullPage:true}) : Promise.resolve();

    // Challenge: exact callback, minimal scope, protected state and correlation cookie.
    const individual = await newPage();
    await individual.goto(base+login);
    await capture(individual,'facebook-login-desktop');
    const individualClaims = facebook('individual');
    const pick = await drive(individual,register+'#individual',individualClaims);
    const request = challenges.at(-1);
    assert.equal(request.redirect_uri,callback);
    assert.equal(request.response_type,'code');
    assert.deepEqual(request.scope.split(/[ ,]/).sort(),['email']);
    assert.ok(request.state.length>20);
    const correlation = (await individual.context().cookies()).find(cookie=>cookie.name.includes('Correlation'));
    assert.ok(correlation?.secure && correlation.httpOnly && correlation.sameSite==='None');

    // Missing correlation, missing state, invalid state, wrong origin and missing antiforgery all fail closed.
    const guest = await newPage(390);
    const before = exchanges.length;
    await guest.goto(await pick.getAttribute('href'));
    await guest.getByText(unavailable).waitFor();
    await guest.goto(base+'/signin-facebook?error=access_denied');
    await guest.getByText(unavailable).waitFor();
    await guest.goto(base+'/signin-facebook?state=invalid&code=forged');
    await guest.getByText(unavailable).waitFor();
    assert.equal(exchanges.length,before,'No code is exchanged without valid state and correlation');
    await capture(guest,'facebook-unavailable-mobile');
    const wrongOrigin = await guest.request.get('http://localhost:'+new URL(base).port+'/signin-facebook',{maxRedirects:0});
    assert.equal(wrongOrigin.status(),404);
    assert.equal((await guest.request.post(base+start,{form:{partner:false},maxRedirects:0})).status(),400);

    // New Individual: Facebook email is only a suggestion and stays unconfirmed until the DeepSprout link is used.
    await pick.click();
    await individual.getByRole('heading',{name:'Create your DeepSprout account'}).waitFor();
    assert.equal(profiles.at(-1),'name,email');
    assert.ok(!new URL(individual.url()).search,'The authorization code is not left in the address bar');
    assert.equal(await individual.getByLabel('Email').inputValue(),individualClaims.email);
    await individual.getByText('Shared by Facebook.').waitFor();
    const external = (await individual.context().cookies()).find(cookie=>cookie.name.includes('FacebookExternal'));
    assert.ok(external?.secure && external.httpOnly && external.sameSite==='Lax');
    await capture(individual,'facebook-registration-desktop');
    assert.equal((await individual.request.post(base+complete,{form:{DisplayName:'Facebook Test',Email:individualClaims.email,AcceptTerms:'true'}})).status(),400);
    await finish(individual);
    await individual.waitForURL(url=>url.pathname===onboarding);
    assert.equal((await session(individual)).email,individualClaims.email);
    assert.equal((await session(individual)).emailConfirmed,false,'Facebook email is not trusted as confirmed');
    assert.equal(await count("dbo.AspNetUserLogins WHERE LoginProvider='Facebook' AND ProviderKey='"+individualClaims.id+"'"),'1');
    assert.equal(await count('dbo.AspNetUserTokens'),'0','No provider tokens are stored');
    assert.equal((await individual.context().cookies()).some(cookie=>cookie.name.includes('FacebookExternal')),false);
    await confirmFromMail(individual,individualClaims.email);
    assert.equal((await session(individual)).emailConfirmed,true);
    await signOut(individual);

    // Returning sign-in uses the stable provider id, even if Facebook reports another email.
    await (await drive(individual,login+'?returnUrl='+encodeURIComponent('https://example.invalid/'),
      {...individualClaims,email:'changed-'+id+'@deepsprout.internal'})).click();
    await individual.waitForURL(url=>url.pathname===onboarding);
    assert.equal((await session(individual)).email,individualClaims.email);
    await signOut(individual);

    // Locked and suspended accounts cannot sign in with Facebook.
    await sql("UPDATE dbo.AspNetUsers SET LockoutEnd=DATEADD(minute,5,SYSUTCDATETIME()) WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await (await drive(individual,login,individualClaims)).click();
    await individual.getByText(unavailable).waitFor();
    await sql("UPDATE dbo.AspNetUsers SET LockoutEnd=NULL WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await sql("UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=UPPER('"+individualClaims.email+"')");
    await (await drive(individual,login,individualClaims)).click();
    await individual.getByText(unavailable).waitFor();

    // Cancellation and provider errors after a valid state.
    await drive(guest,login,facebook('cancel'));
    await guest.getByRole('link',{name:'Cancel Facebook sign-in'}).click();
    await guest.getByText(/Facebook sign-in was cancelled/).waitFor();
    await capture(guest,'facebook-cancelled-mobile');
    await drive(guest,login,facebook('error'));
    await guest.getByRole('link',{name:'Simulate provider error'}).click();
    await guest.getByText(unavailable).waitFor();
    for (const claims of [facebook('no-id',{id:undefined})]) {
      await (await drive(guest,login,claims)).click();
      await guest.getByText(unavailable).waitFor();
    }

    // Missing provider email: the person supplies one and confirms it through DeepSprout.
    const noEmail = await newPage(390);
    const noEmailClaims = facebook('no-email',{email:undefined});
    const typed = 'fb-typed-'+id+'@deepsprout.internal';
    await (await drive(noEmail,register+'#individual',noEmailClaims)).click();
    await noEmail.getByText('Facebook did not share an email address.',{exact:false}).waitFor();
    assert.equal(await noEmail.getByLabel('Email').inputValue(),'');
    await capture(noEmail,'facebook-missing-email-mobile');
    assert.equal(await noEmail.evaluate(()=>document.documentElement.scrollWidth),390);
    await finish(noEmail,'');
    await noEmail.getByText('Enter your email address.').waitFor();
    await finish(noEmail,typed);
    await noEmail.waitForURL(url=>url.pathname===onboarding);
    assert.equal((await session(noEmail)).email,typed);
    assert.equal((await session(noEmail)).emailConfirmed,false);
    assert.ok(mail.some(item=>item.recipient.includes(typed)));

    // Partner continuity: no Individual profile, no Institution or staff authority, email gate still applies.
    const partner = await newPage(390);
    const partnerClaims = facebook('partner');
    await (await drive(partner,register+'?partner=true',partnerClaims)).click();
    await partner.getByRole('heading',{name:'Create your Partner account'}).waitFor();
    await capture(partner,'facebook-partner-registration-mobile');
    await finish(partner);
    await partner.waitForURL(url=>url.pathname==='/account/verify-email');
    await partner.getByText(/A new code was sent/).waitFor();
    await partner.getByRole('heading',{name:'Verify your email'}).waitFor();
    assert.equal((await session(partner)).emailConfirmed,false);
    assert.equal((await partner.request.get(base+'/api/onboarding')).status(),403);
    assert.deepEqual(await (await partner.request.get(base+'/api/institutions/mine')).json(),[]);
    assert.equal((await partner.request.get(base+'/api/institutions/verification')).status(),403);
    assert.deepEqual(await (await partner.request.get(base+'/api/initiative-staff/mine')).json(),[]);
    assert.equal(await count('personal.IndividualProfile WHERE PersonId='+personOf(partnerClaims.email)),'0');
    await confirmFromMail(partner,partnerClaims.email);
    await partner.goto(base+'/account/verify-email');
    await partner.waitForURL(url=>url.pathname==='/partner/application');
    await partner.locator('legend',{hasText:'Institution details'}).waitFor();

    // Existing password account with the same email: never merged automatically.
    const createPasswordAccount = async (page,email) => {
      await page.goto(base+register+'#individual');
      await page.locator('#full-name').fill('Local Account');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(password);
      await page.locator('#confirm-password').fill(password);
      await page.locator('#terms').check();
      await page.getByRole('button',{name:'Create account',exact:true}).click();
      await page.waitForURL(url=>url.pathname===onboarding);
    };
    const localClaims = facebook('local');
    const local = await newPage(390);
    await createPasswordAccount(local,localClaims.email);
    await sql("UPDATE personal.IndividualProfile SET OnboardingStage='Home' WHERE PersonId="+personOf(localClaims.email));
    await signOut(local);
    await (await drive(local,login,localClaims)).click();
    await local.getByRole('heading',{name:'Connect Facebook to your account'}).waitFor();
    await capture(local,'facebook-connect-existing-mobile');
    assert.equal((await local.request.get(base+'/api/institutions/mine',{maxRedirects:0})).status(),401);
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.id+"'"),'0');
    await local.getByLabel('DeepSprout password').fill('incorrect password');
    await local.getByRole('button',{name:'Connect and sign in'}).click();
    await local.getByText(/Your password could not be confirmed/).waitFor();
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.id+"'"),'0');
    await local.getByLabel('DeepSprout password').fill(password);
    await local.getByRole('button',{name:'Connect and sign in'}).click();
    await local.waitForURL(url=>url.pathname===home);
    assert.equal((await session(local)).email,localClaims.email);
    assert.equal((await session(local)).emailConfirmed,false,'Linking Facebook never confirms the email');
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+localClaims.id+"'"),'1');
    await signOut(local);
    await (await drive(local,login,localClaims)).click();
    await local.waitForURL(url=>url.pathname===home);
    await signOut(local);
    // The same account still signs in with its password.
    await local.goto(base+login);
    await local.locator('#email').fill(localClaims.email);
    await local.locator('#password').fill(password);
    await local.locator('#login-form button[type=submit]').click();
    await local.waitForURL(url=>url.pathname===home);

    // Explicit linking from Account security, with a Facebook profile that has a different email.
    const manual = await newPage();
    const manualEmail = 'fb-manual-'+id+'@deepsprout.internal';
    const manualClaims = facebook('manual',{email:'someone-else-'+id+'@deepsprout.internal'});
    await createPasswordAccount(manual,manualEmail);
    await manual.goto(base+'/account/profile');
    await manual.getByRole('link',{name:'Connect Facebook sign-in'}).click();
    await manual.getByLabel('Current password').fill('incorrect password');
    await manual.getByRole('button',{name:'Continue with Facebook',exact:true}).click();
    await manual.getByText(/Your password could not be confirmed/).waitFor();
    await manual.getByLabel('Current password').fill(password);
    providerAccount = manualClaims;
    await manual.getByRole('button',{name:'Continue with Facebook',exact:true}).click();
    await manual.getByRole('link',{name:'Use this test account'}).click();
    await manual.getByRole('button',{name:'Connect Facebook',exact:true}).waitFor();
    await capture(manual,'facebook-link-confirm-desktop');
    assert.equal((await manual.request.post(base+'/account/facebook/link/confirm',{maxRedirects:0})).status(),400);
    await manual.getByRole('button',{name:'Connect Facebook',exact:true}).click();
    await manual.waitForURL(url=>url.pathname==='/account/profile');
    await manual.getByText('Facebook sign-in is connected.').first().waitFor();
    assert.equal((await session(manual)).email,manualEmail);
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+manualClaims.id+"'"),'1');
    assert.equal(await count('iam.Person WHERE NormalizedEmail=UPPER(\''+manualClaims.email+'\')'),'0');

    // A Facebook identity already linked elsewhere cannot be attached to a second account.
    const other = await newPage();
    await createPasswordAccount(other,'fb-other-'+id+'@deepsprout.internal');
    await other.goto(base+'/account/facebook/link');
    await other.getByLabel('Current password').fill(password);
    providerAccount = manualClaims;
    await other.getByRole('button',{name:'Continue with Facebook',exact:true}).click();
    await other.getByRole('link',{name:'Use this test account'}).click();
    await other.getByRole('button',{name:'Connect Facebook',exact:true}).click();
    await other.getByText(/already connected to another DeepSprout account/).waitFor();
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+manualClaims.id+"'"),'1');

    // Concurrent registration of one Facebook identity creates exactly one Person, user and login.
    const first = await newPage(), second = await newPage(390);
    const race = facebook('concurrent');
    for (const page of [first,second]) {
      await (await drive(page,login,race)).click();
      await page.getByRole('heading',{name:'Create your DeepSprout account'}).waitFor();
    }
    const responses = await Promise.all([first,second].map(async page=>page.request.post(base+complete,{
      maxRedirects:0,form:{__RequestVerificationToken:await page.locator('input[name=__RequestVerificationToken]').inputValue(),
        DisplayName:'Concurrent Test',Email:race.email,AcceptTerms:'true'}})));
    assert.deepEqual(responses.map(response=>response.status()).sort(),[200,302]);
    assert.equal(await count("iam.Person WHERE NormalizedEmail=UPPER('"+race.email+"')"),'1');
    assert.equal(await count("dbo.AspNetUsers WHERE NormalizedEmail=UPPER('"+race.email+"')"),'1');
    assert.equal(await count("dbo.AspNetUserLogins WHERE ProviderKey='"+race.id+"'"),'1');

    // Facebook sign-in grants no role, Institution membership, staff appointment or Admin authority.
    const facebookPeople = "(SELECT u.PersonId FROM dbo.AspNetUsers u JOIN dbo.AspNetUserLogins l ON l.UserId=u.Id WHERE l.LoginProvider='Facebook')";
    assert.equal(await count('dbo.AspNetUserRoles WHERE UserId IN (SELECT UserId FROM dbo.AspNetUserLogins WHERE LoginProvider=\'Facebook\')'),'0');
    assert.equal(await count('org.OrganizationMember WHERE PersonId IN '+facebookPeople),'0');
    assert.equal(await count('org.StaffAppointment WHERE PersonId IN '+facebookPeople),'0');
    assert.equal(await count("iam.Person WHERE PlatformRole IS NOT NULL AND Id IN "+facebookPeople),'0');

    assert.equal(hostOutput.includes(appSecret),false);
    assert.equal(hostOutput.includes(accessToken),false);
    assert.ok(exchanges.every(code=>!hostOutput.includes(code)));
    assert.deepEqual(errors,[]);
  } finally {
    if (browser) await browser.close();
    if (child?.exitCode===null && child.signalCode===null) {
      const exited = once(child,'exit');
      child.kill();
      await exited;
    }
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve=>smtp.close(resolve));
    await new Promise(resolve=>provider.close(resolve));
  }
}
