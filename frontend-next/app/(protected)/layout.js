import Layout from "../../src/components/Layout";
import { KycApprovalRoute, ProtectedRoute } from "../../src/components/RouteGuards";

export default function ProtectedLayout({ children }) {
  return (
    <ProtectedRoute>
      <KycApprovalRoute>
        <Layout>{children}</Layout>
      </KycApprovalRoute>
    </ProtectedRoute>
  );
}


// sujithav.pixelweb@gmail.com