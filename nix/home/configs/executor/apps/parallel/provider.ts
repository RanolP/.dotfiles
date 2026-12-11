import { defineProvider, oauth2 } from "apps"
import { mcpHealth } from "apps/mcp"

// `?login` is what makes the server ask for OAuth: the bare /mcp answers anonymously and
// publishes no protected-resource metadata, so discovery has nothing to read there.
export const url = "https://mcp.parallel.ai/mcp?login"

/** The headers that send an account's token to the server. */
export const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
})

export const provider = defineProvider({
  name: "parallel",
  hosts: ["mcp.parallel.ai"],
  auth: {
    oauth: oauth2({ discover: url })
  },
  // Check an account by connecting to the server with it and listing its tools.
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
})
