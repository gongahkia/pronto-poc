import {render,screen,cleanup,within} from '@testing-library/react';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {StrictMode,type ComponentProps} from 'react';
const mocks=vi.hoisted(()=>({requireUser:vi.fn(),getSessionUser:vi.fn(),assertDemoActor:vi.fn(),redirect:vi.fn((path:string)=>{throw new Error(`redirect:${path}`);}),notFound:vi.fn(()=>{throw new Error('not-found');})}));
vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser,getSessionUser:mocks.getSessionUser}));
vi.mock('@/lib/customer-demo',()=>({assertDemoActor:mocks.assertDemoActor}));
vi.mock('next/navigation',()=>({redirect:mocks.redirect,notFound:mocks.notFound,usePathname:()=>'/client/home'}));
vi.mock('next/link',()=>({default:({children,href}:ComponentProps<'a'>)=><a href={href}>{children}</a>}));
vi.mock('@/lib/demo-business-branding',()=>({getDemoBusinessPresentation:async()=>({name:'Sample Bistro'})}));
import DemoEntryPage from '@/app/demo/page';
import Home from '@/app/page';
import LoginPage from '@/app/login/page';
import EnterDemoPage from '@/app/enter/page';
import {SelfServeWorkspace} from '@/components/self-serve/workspace';
import {DemoError,DEMO_CLIENT_ID} from '@/lib/customer-demo-boundary';
const user={userId:'reviewer',clientId:DEMO_CLIENT_ID,email:'guest@guest.invalid',name:'Keith',role:'client'};
beforeEach(()=>{vi.clearAllMocks();mocks.requireUser.mockResolvedValue(user);mocks.getSessionUser.mockResolvedValue(user);mocks.assertDemoActor.mockResolvedValue(undefined);vi.stubEnv('PRONTO_CUSTOMER_DEMO_ENABLED','1');});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllEnvs();});
describe('guided demo entry',()=>{
  it('opens Workspace Home for a signed-in reviewer when the simulator is off',async()=>{
    vi.stubEnv('PRONTO_CUSTOMER_SIMULATOR_ENABLED','0');
    vi.stubEnv('PRONTO_SELF_SERVE_ENABLED','1');
    await expect(DemoEntryPage({searchParams:Promise.resolve({})})).rejects.toThrow('redirect:/client/home');
    expect(mocks.assertDemoActor).toHaveBeenCalledWith(user);
  });
  it('starts one guest POST for Workspace Home without a chooser or a name field',async()=>{
    vi.stubEnv('PRONTO_CUSTOMER_SIMULATOR_ENABLED','0');
    vi.stubEnv('PRONTO_SELF_SERVE_ENABLED','1');
    mocks.getSessionUser.mockResolvedValue(null);
    const requestSubmit = vi.spyOn(HTMLFormElement.prototype,'requestSubmit').mockImplementation(()=>{});
    const page = await DemoEntryPage({searchParams:Promise.resolve({next:'/admin'})});
    expect(requestSubmit).not.toHaveBeenCalled();
    const {container} = render(<StrictMode>{page}</StrictMode>);
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    const form = container.querySelector('form')!;
    expect(form.getAttribute('action')).toBe('/api/auth/guest');
    expect(form.method).toBe('post');
    expect(new FormData(form).get('next')).toBe('/client/home');
    expect(screen.queryByLabelText(/Your name/)).toBeNull();
    expect(screen.queryByRole('heading',{name:'Open your business workspace'})).toBeNull();
  });
  it('waits for a manual retry after failure or sign-out',async()=>{
    vi.stubEnv('PRONTO_CUSTOMER_SIMULATOR_ENABLED','0');
    mocks.getSessionUser.mockResolvedValue(null);
    const requestSubmit = vi.spyOn(HTMLFormElement.prototype,'requestSubmit').mockImplementation(()=>{});
    const view = render(await DemoEntryPage({searchParams:Promise.resolve({error:'Try again later.',next:'/client/rules'})}));
    expect(screen.getByRole('alert').textContent).toBe('Try again later.');
    expect(screen.getByRole('button',{name:'Try again'})).toBeTruthy();
    expect(new FormData(view.container.querySelector('form')!).get('next')).toBe('/client/rules');
    view.rerender(await DemoEntryPage({searchParams:Promise.resolve({signedOut:'1'})}));
    expect(screen.getByRole('button',{name:'Open workspace'})).toBeTruthy();
    expect(requestSubmit).not.toHaveBeenCalled();
  });
  it('leaves Home in the sidebar without the old logo or workspace access link',()=>{
    const initial = {settings:null,sources:[],rules:[],conflicts:[],jobs:[]};
    render(<SelfServeWorkspace name="Fixture" initial={initial} simulatorEnabled={false}><p>Home content</p></SelfServeWorkspace>);
    expect(within(screen.getByRole('navigation',{name:'Workspace'})).getByRole('link',{name:'Home'}).getAttribute('href')).toBe('/client/home');
    expect(screen.queryByRole('link',{name:/pronto/i})).toBeNull();
    expect(screen.queryByRole('link',{name:'Workspace access'})).toBeNull();
  });
  it('offers both views after checking the existing authenticated demo identity',async()=>{
    render(await DemoEntryPage({searchParams:Promise.resolve({})}));
    expect(mocks.assertDemoActor).toHaveBeenCalledWith(user);
    expect(screen.getByRole('link',{name:/Guest \/ customer/}).getAttribute('href')).toBe('/demo/customer');
    expect(screen.getByRole('link',{name:/Client \/ business/}).getAttribute('href')).toBe('/client/inbox');
    expect(screen.getByText(/Welcome, Keith/)).toBeTruthy();
  });
  it('lets a new visitor choose either view directly with an optional name',async()=>{
    mocks.getSessionUser.mockResolvedValue(null);
    render(await DemoEntryPage({searchParams:Promise.resolve({})}));
    expect(screen.getByRole('button',{name:/Guest \/ customer/}).getAttribute('value')).toBe('/demo/customer');
    expect(screen.getByRole('button',{name:/Client \/ business/}).getAttribute('value')).toBe('/client/inbox');
    expect(screen.getByLabelText(/Your name/).hasAttribute('required')).toBe(false);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(mocks.assertDemoActor).not.toHaveBeenCalled();
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });
  it('routes anonymous home and legacy entry links to the chooser',async()=>{
    mocks.getSessionUser.mockResolvedValue(null);
    await expect(Home()).rejects.toThrow('redirect:/demo');
    await expect(LoginPage({searchParams:Promise.resolve({})})).rejects.toThrow('redirect:/demo');
    await expect(EnterDemoPage({searchParams:Promise.resolve({})})).rejects.toThrow('redirect:/demo');
  });
  it('keeps ordinary sign-in available when the demo is disabled',async()=>{
    vi.stubEnv('PRONTO_CUSTOMER_DEMO_ENABLED','');mocks.getSessionUser.mockResolvedValue(null);
    await expect(Home()).rejects.toThrow('redirect:/login');
    render(await LoginPage({searchParams:Promise.resolve({})}));
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    await expect(DemoEntryPage({searchParams:Promise.resolve({})})).rejects.toThrow('not-found');
    await expect(EnterDemoPage({searchParams:Promise.resolve({})})).rejects.toThrow('not-found');
  });
  it('shows only Pronto Admin branding on the private pilot plain login',async()=>{
    vi.stubEnv('PRONTO_CUSTOMER_DEMO_ENABLED','0');vi.stubEnv('PRONTO_PRIVATE_PILOT_ENABLED','1');mocks.getSessionUser.mockResolvedValue(null);
    render(await LoginPage({searchParams:Promise.resolve({})}));
    expect(screen.getByRole('heading',{name:'Pronto Admin'})).toBeTruthy();
    expect(screen.queryByText('Customer service grounded in your business.')).toBeNull();
    expect(screen.queryByText('Open your Pronto workspace.')).toBeNull();
    expect(screen.queryByRole('heading',{name:'Sign in'})).toBeNull();
    expect(screen.getByLabelText('Email')).toBeTruthy();expect(screen.getByLabelText('Password')).toBeTruthy();
  });
  it('shows a compact sign-in and preserves the private client setup destination', async () => {
    vi.stubEnv('PRONTO_CUSTOMER_DEMO_ENABLED', '0');
    vi.stubEnv('PRONTO_PRIVATE_PILOT_ENABLED', '1');
    mocks.getSessionUser.mockResolvedValue(null);
    render(await LoginPage({searchParams: Promise.resolve({next: '/client/setup'})}));
    expect(screen.getByRole('heading', {name: 'Pronto'})).toBeTruthy();
    expect(screen.queryByText('Customer service grounded in your business.')).toBeNull();
    expect(screen.queryByText('Answers from your business information')).toBeNull();
    const form = screen.getByRole('button', {name: 'Sign in'}).closest('form');
    expect(form?.querySelector('input[name="next"]')?.getAttribute('value')).toBe('/client/setup');
  });
  it('does not render the chooser for an unavailable or unauthorized demo',async()=>{
    mocks.assertDemoActor.mockRejectedValue(new DemoError('Unavailable',404));
    await expect(DemoEntryPage({searchParams:Promise.resolve({})})).rejects.toThrow('not-found');
  });
  it('sends returning demo reviewers to the chooser without changing normal account routing',async()=>{
    await expect(Home()).rejects.toThrow('redirect:/demo');
    mocks.getSessionUser.mockResolvedValue({...user,clientId:'another-business'});
    await expect(Home()).rejects.toThrow('redirect:/client');
    mocks.getSessionUser.mockResolvedValue(user);
    vi.stubEnv('PRONTO_CUSTOMER_DEMO_ENABLED','');
    await expect(Home()).rejects.toThrow('redirect:/client');
    mocks.getSessionUser.mockResolvedValue({...user,role:'operator'});
    await expect(Home()).rejects.toThrow('redirect:/account');
  });
});
