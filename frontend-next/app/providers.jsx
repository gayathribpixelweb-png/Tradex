"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "../src/context/AuthContext";


export default function Providers({ children }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {children}
        
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: "#151a24",
              color: "#e8edf4",
              border: "1px solid #252c3a",
            },
          }}
        />
      </AuthProvider>
    </QueryClientProvider>
  );
}
