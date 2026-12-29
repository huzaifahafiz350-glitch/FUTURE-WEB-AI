import { config } from 'dotenv'

// npm runs a workspace script inside its own folder, while the .env file is at the root of the repository.
config({ path: ['.env', '../../.env'], quiet: true })
