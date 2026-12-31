# Nami

Toca as MP3 do seu OneDrive e mostra a letra sincronizada. Uso pessoal. Faça a instalação no computador; leva uns 20 minutos.

## 1. Publicar no GitHub Pages

1. Em github.com, crie um repositório **público** chamado `verso`.
2. Em **Add file > Upload files**, envie todos os arquivos desta pasta (os arquivos soltos, não a pasta nem o .zip).
3. Em **Settings > Pages**, escolha **Deploy from a branch**, `main`, `/ (root)` e salve.
4. Em alguns minutos o app abre em `https://SEU-USUARIO.github.io/verso/`.

O repositório é público, mas contém só o código. Suas músicas, seu login e o ID do aplicativo não ficam nele.

## 2. Registrar na Microsoft

Os nomes dos menus podem mudar um pouco.

1. Abra o endereço do app e copie a **URI de redirecionamento** mostrada na tela.
2. Entre em https://entra.microsoft.com com sua conta **pessoal**. Se aparecer que você não tem um diretório, crie antes uma conta gratuita do Azure (o cadastro pode pedir telefone e cartão).
3. Vá em **Registros de aplicativo > Novo registro**.
   - Nome: `Verso`
   - Tipos de conta: **somente contas pessoais da Microsoft**
   - URI de redirecionamento: plataforma **Aplicativo de página única (SPA)** e cole o endereço copiado, com a barra no final
4. Registre e copie o **ID do aplicativo (cliente)**. Não é preciso criar segredo.

## 3. Usar no celular

1. Abra o endereço no Chrome do Android, cole o ID e entre com a Microsoft.
2. Escolha a pasta das músicas.
3. No menu do Chrome, toque em **Adicionar à tela inicial > Instalar**.
4. Se a música parar com a tela apagada: Configurações > Apps > Chrome > Bateria > **Sem restrições**.

## Artistas

O app abre na aba **Artistas**, em ordem alfabética, cada um com uma foto de divulgação. Tocar no artista abre uma página com a foto grande e os álbuns dele.
A foto vem do TheAudioDB (fotos enviadas pela comunidade) ou, se não houver, da Wikipédia. Na primeira vez as fotos aparecem aos poucos; depois ficam guardadas no aparelho.
Para usar uma foto sua, salve `artist.jpg` na pasta do artista (por exemplo `Músicas/Legião Urbana/artist.jpg`) e use ⋯ > Atualizar índice.
Os artistas seguem a tag artista do álbum, então participações especiais não viram artistas separados.

## Pesquisar nas listas

Artistas, Álbuns, Músicas e Pastas têm um campo de pesquisa no alto, que continua visível ao rolar e filtra só aquela lista. No Início, ele procura em tudo.

## Estante de álbuns

A aba **Álbuns** mostra as capas. Tocar em uma capa abre o álbum com as faixas em ordem.
A capa vem de uma imagem na pasta do álbum (`cover.jpg`, `folder.jpg` ou `front.jpg`) ou, se não houver, da capa gravada dentro da MP3.
Cada capa é baixada uma vez e fica guardada no aparelho.
Os álbuns são separados pelas tags álbum e artista do álbum. Sem essas tags, cada pasta vira um álbum.
Sem tags, o app lê artista, álbum e ano pelo nome das pastas, como `Legião Urbana / 1986 - Dois` ou `Legião Urbana - Dois (1986)`.
Quando não há capa na pasta nem na MP3, ou falta o ano, o app procura na internet pelo artista e nome do álbum (TheAudioDB, depois MusicBrainz e Cover Art Archive). O resultado fica guardado no aparelho.

## Pesquisar artista e álbum

O botão **Pesquisar** (na página do álbum, na página do artista e na tela da música tocando) procura na internet capas do álbum, fotos do artista, o texto sobre o álbum e a biografia do artista, com ano, gênero, gravadora e país (TheAudioDB, MusicBrainz com Cover Art Archive e Wikipédia).
Se o nome estiver errado, corrija nos campos e pesquise de novo. Tocar numa capa ou foto passa a usá-la no Nami (só neste aparelho; o arquivo no OneDrive não muda). **Voltar à capa original** desfaz.
Em **Edições do disco**, como no "Procurar informações do álbum" do Media Player, o Nami lista as edições do álbum no MusicBrainz (ano, país, gravadora, formato, número de faixas), com as que têm o mesmo número de músicas que o seu primeiro. Tocando numa edição, ele mostra as faixas dela lado a lado com as suas. **Usar esta edição** salva a capa como `cover.jpg` na pasta do álbum e abre a edição do álbum já preenchida (números e nomes das faixas, álbum, artista do álbum e ano), com o que mudou em cor. Você confere e toca em **Salvar**.
Se nenhuma imagem servir, use **Usar uma foto do aparelho** ou **Colar o endereço de uma imagem** (por exemplo, copiado do Google Imagens). A foto escolhida vale também para o nome oficial do artista, e capa e foto acompanham o álbum quando você muda o nome dele em Editar.
Embaixo há atalhos para pesquisar no Google, nas imagens do Google e no YouTube.

## Editar músicas

Toque no **✎** ao lado de uma música (ou na tela da música tocando) para mudar, como no Mp3tag, o nome do arquivo, a faixa, o título, o artista, o artista do álbum, o álbum, o número do disco e o ano.
Na página do álbum, **✎ Editar** muda artista, artista do álbum, álbum, número do disco e ano de todas as faixas de uma vez, e mostra a lista de faixas para mudar número, título e nome do arquivo de cada uma (com atalhos para numerar em ordem e montar os nomes dos arquivos).
As informações são gravadas dentro da MP3 (tags ID3), no próprio OneDrive, então valem também em outros players. Capa, gênero e o som não mudam.
Na primeira edição o app pede permissão para alterar arquivos: você vai para a tela da Microsoft, aceita e volta.
Se o arquivo não tem as informações, ou elas estão erradas, toque em **Descobrir pelo som** na edição da música. O Nami lê o começo do arquivo, calcula no aparelho uma impressão digital do som (Chromaprint) e envia só ela, com a duração e as chaves, ao AcoustID. Escolha a opção certa, confira os campos preenchidos e toque em **Salvar**. Na primeira vez ele pede as duas chaves grátis do AcoustID (a do aplicativo e a sua pessoal), que ficam só no aparelho.
Se a música tiver um `.lrc` com o mesmo nome, ele é renomeado junto. Arquivos que não são MP3 só podem ter o nome do arquivo trocado.

## Letras

Ordem de busca: arquivo `.lrc` com o mesmo nome e na mesma pasta da MP3, depois o LRCLIB. Para o LRCLIB, o app envia artista, título, álbum e duração da música, nada mais.
Se vier a letra errada ou fora do tempo, use o botão **Letra**.
Sem tags na MP3, o app usa o nome do arquivo no formato `Artista - Título.mp3`.

## Problemas comuns

- **redirect_uri inválida:** o endereço registrado tem que ser idêntico ao mostrado no app, e do tipo SPA (não "Web").
- **Músicas novas não aparecem:** menu ⋯ > Atualizar índice. O app guarda a lista de músicas no aparelho e só relê o OneDrive quando você pede; a tela fica acesa durante a leitura e, se ela parar no meio, continua de onde parou quando você volta ao app (em até 3 dias).
- **Pede login de novo:** a Microsoft limita o login de apps web a 24 horas. O app renova ao abrir; às vezes basta tocar na sua conta.
