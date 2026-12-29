import AuthLayout from "../../src/components/AuthLayout";
import { PublicOnlyRoute } from "../../src/components/RouteGuards";

export default function AuthenticationLayout({ children }) {
  return (
    <PublicOnlyRoute>
      <AuthLayout>{children}</AuthLayout>
    </PublicOnlyRoute>
  );
}
