# LocalMind

A local web app built with StencilJS that allows users to interact offline with large language models (LLMs) via a simple and intuitive UI. Users can install and manage LLMs directly from the app via Ollama.

![LocalMind UI](https://i.imgur.com/ZjSQtjU.png)

## Features

- **Projects & Sources** - Group chats into projects with their own reference files.
- **Local Image Generation** - Create and edit images right on your machine.
- **Local Image Upscaling** - Upscale uploaded or generated images right on your machine.
- **Highly Customizable** - Fine-tune models, tools, and UI with plenty of settings.
- **Ollama Cloud Support** - Go fully local offline or connect to cloud Ollama models.
- **Built-in Tool Calling** - Code execution, maps, weather, system info, and more.
- **Private Web Search** - Spin up a local SearXNG instance directly from the app.
- **PDF Report Generation** - Generate structured, themed PDF reports straight from chat.
- **Persistent Memory** - Remembers facts and preferences across chats, with separate read/save controls.
- **Temporary Chats** - Go off-the-record with chats that aren't saved to your history.
- **Speech-to-Text** - Dictate prompts hands-free with local voice recognition.
- **Text-to-Speech** - Listen to responses read aloud with local voices.

## Getting Started

### Prerequisites

| Name        | Version    | Download                            |
| ----------- | ---------- | ----------------------------------- |
| **Git**     | Latest     | [git-scm.com](https://git-scm.com/) |
| **Node.js** | LTS (v18+) | [nodejs.org](https://nodejs.org/)   |
| **Ollama**  | Latest     | [ollama.com](https://ollama.com/)   |

### Installation Steps

1. **Clone the repository**

   ```sh
   git clone -b master https://github.com/JoyGHub/LocalMind.git
   ```

2. **Enter the project folder**

   ```sh
   cd LocalMind
   ```

3. **Run setup**

   ```sh
   npm run setup
   ```

4. **Start LocalMind**

   ```sh
   npm run start
   ```

## License

This project is licensed under the Apache-2.0 License.
