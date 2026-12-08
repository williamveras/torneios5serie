import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import EmailLanguage from "./pages/EmailLanguage";
import Home from "./pages/Home";
import Index from "./pages/Index";
import Auth from "./pages/Auth";
import PublicTournament from "./pages/PublicTournament";
import PublicRegistration from "./pages/PublicRegistration";
import ResetPassword from "./pages/ResetPassword";
import AccountApprovals from "./pages/AccountApprovals";
import WhatsAppReminders from "./pages/WhatsAppReminders";
import OrganizationInvite from "./pages/OrganizationInvite";
import NotFound from "./pages/NotFound";

import LanguageSelector from "@/components/public/LanguageSelector";

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <LanguageSelector />
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/admin" element={<Index />} />
          <Route path="/account-approvals" element={<AccountApprovals />} />
          <Route path="/whatsapp-reminders" element={<WhatsAppReminders />} />
          <Route path="/organization-invite" element={<OrganizationInvite />} />
          <Route path="/email-language" element={<EmailLanguage />} />
          <Route path="/auth" element={<Auth />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/p/:tournamentId" element={<PublicTournament />} />
          <Route path="/inscricao/:token" element={<PublicRegistration />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
