import { AdminRoute } from "../../../src/components/RouteGuards";

export default function AdminLayout({ children }) {
  return <AdminRoute>{children}</AdminRoute>;
}
