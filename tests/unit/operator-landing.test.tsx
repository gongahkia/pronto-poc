import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({user:vi.fn()}));
vi.mock("@/lib/auth",()=>({requireUser:mocks.user}));
vi.mock("next/navigation",()=>({redirect:(url:string)=>{throw new Error(`redirect:${url}`);}}));
import AccountPage from "@/app/account/page";
import AccessPage from "@/app/access/page";
beforeEach(()=>{
  vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED","1");vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED","0");vi.stubEnv("PRONTO_DEPLOYMENT_PROFILE","standard");
  mocks.user.mockResolvedValue({userId:"operator",role:"operator",clientId:null,email:"fixture@operator.invalid",name:"Operator"});
});
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.clearAllMocks();});
describe("operator landing",()=>{
  it("replaces the private account chooser and stale access page with the admin dashboard",async()=>{
    await expect(AccountPage()).rejects.toThrow("redirect:/admin");
    await expect(AccessPage({searchParams:Promise.resolve({})})).rejects.toThrow("redirect:/admin");
  });
  it("lets a pilot operator choose the client app from the business-role access page",async()=>{
    render(await AccessPage({searchParams:Promise.resolve({reason:"business-role"})}));
    expect(screen.queryByText(/requires a Pronto operator account/)).toBeNull();
  });
  it("removes the business inbox option on ordinary operator accounts",async()=>{
    vi.stubEnv("PRONTO_PRIVATE_PILOT_ENABLED","0");render(await AccountPage());
    expect(screen.queryByRole("link",{name:"Open business inbox"})).toBeNull();
    expect(screen.queryByRole("link",{name:"Open Pronto administration"})).toBeNull();
    expect(screen.getByText("Your Pronto account")).toBeTruthy();
  });
  it("keeps a merchant denied access to operator functions",async()=>{
    mocks.user.mockResolvedValue({userId:"owner",role:"client",clientId:"business",email:"owner@fixture.invalid",name:"Owner"});
    render(await AccessPage({searchParams:Promise.resolve({reason:"operator-role"})}));
    expect(screen.getByText(/requires a Pronto operator account/)).toBeTruthy();
  });
});
