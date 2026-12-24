# LocalMind

LocalMind is a local web application built with StencilJS that allows users to interact offline with large language models (LLMs) via a simple and intuitive UI. Users can install and manage LLMs directly from the application via [Ollama](https://ollama.com/).

![LocalMind UI](https://i.imgur.com/ZjSQtjU.png)

## Features

- Simple and responsive UI to interact with local LLMs.
- Easy installation of models via the app interface.
- Built with StencilJS for fast and lightweight performance.
- Select Off, Low, Medium, or High thinking on models that support Ollama thinking controls.
- Run short Python and JavaScript snippets with tool-capable models.
- Install and manage a private local SearXNG search instance from Web Search settings without Docker or terminal commands.

## Getting Started

### Prerequisites

| Name                        | Version             | Download                              |
| --------------------------- | ------------------- | ------------------------------------- |
| **Git** (includes Git Bash) | Latest              | [git-scm.com](https://git-scm.com/)   |
| **Node.js** (includes npm)  | LTS (v18+)          | [nodejs.org](https://nodejs.org/)     |
| **Python**                  | 64-bit, 3.10 – 3.14 | [python.org](https://www.python.org/) |
| **Ollama**                  | Latest              | [ollama.com](https://ollama.com/)     |

> **Note:** Python 3.15 is not currently supported because Piper's `onnxruntime` dependency does not provide a compatible package. Keep Ollama running while using LocalMind.

### Installation Steps

Open **Git Bash** and run each command below in order:

1. **Clone the repository** — Downloads the LocalMind project files from GitHub to your computer.

   ```sh
   git clone -b master https://github.com/JoyGHub/LocalMind.git
   ```

2. **Enter the project folder** — Moves into the newly cloned `LocalMind` directory.

   ```sh
   cd LocalMind
   ```

3. **Create a virtual environment** — Creates an isolated Python 3.14 environment in a `.venv` folder so project packages stay separate from your global Python installation.

   ```sh
   py -3.14 -m venv .venv
   ```

4. **Activate the virtual environment** — Activates `.venv` in your current Git Bash session so the `python` command uses the virtual environment.

   ```sh
   source .venv/Scripts/activate
   ```

5. **Install Python dependencies** — Installs all required packages for the Python backends into the activated virtual environment.

   ```sh
   python -m pip install -r backend/requirements.txt
   ```

6. **Install Node.js dependencies** — Downloads and installs the frontend packages required by StencilJS.

   ```sh
   npm install
   ```

7. **Start LocalMind** — Launches the UI and both backends together.

   ```sh
   npm run start
   ```

### Code Execution

Tool-capable models can run Python snippets with the backend's Python interpreter and JavaScript snippets with Node.js. Standard output and errors appear while code is running. Each execution uses a temporary working directory that is removed afterward. Runs default to a 10-second timeout and are capped at 30 seconds; the model can make up to five tool-execution rounds per prompt.

Code runs as the current operating-system user. The temporary working directory and timeout are not an OS security sandbox: executed code may still access files, processes, and network resources available to that user. Use code execution only with models and prompts you trust. Node.js must be available on `PATH` to run JavaScript snippets.

Run the backend execution tests with:

```sh
python -m unittest backend.test_code_execution
```

### Setting Up Large Language Models (LLMs)

Once the app is running, follow these steps to set up and use an LLM:

1. **Install Ollama**
   - Download and install Ollama from their official website: [ollama.com](https://ollama.com/).
   - Follow the installation instructions for your operating system.

2. **Download a Model via UI**
   - Open LocalMind in your browser.
   - Enter the name of the LLM you want to install (e.g., `llama3.3`, `llama3.2`, `gemma:7b`, `deepseek-r1:7b`) into the input field.
   - Click the "Install Model" button.
   - The app will download and install the model for you.

3. **Download a Model via Terminal**

   You can also pull, remove, and run models via the terminal (Command Prompt / Windows PowerShell) by using the following commands:
   - **Show all available commands:**
     ```sh
     ollama help
     ```
   - **Pull a model:**
     ```sh
     ollama pull llama3.2
     ```
   - **Remove a model:**
     ```sh
     ollama rm llama3.2
     ```
   - **Run a model:**
     ```sh
     ollama run llama3.2
     ```

### Example Model Names

Some popular model names you can try installing:

- `llama3.3`
- `llama3.2`
- `gemma:7b`
- `mistral`
- `deepseek-r1:7b`

### Verifying Installation

Once the model is installed successfully, you can select it via the app interface.

## Troubleshooting

If you encounter any issues:

- Ensure Ollama is properly installed and running.
- Check your internet connection when downloading models.
- Review the browser console for any errors related to the app.

## License

This project is licensed under the Apache-2.0 License.
