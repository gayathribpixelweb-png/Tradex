import UnsupportedAuthPage from "../../../src/auth/UnsupportedAuthPage";

export const instant = false;

export default function Page() {
  return <UnsupportedAuthPage title="Verify your email" isVerify />;
}
